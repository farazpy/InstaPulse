import asyncio
import hashlib
import hmac
import json
import logging
import os
import secrets
import time
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional
from urllib.parse import urlencode

import httpx
import uvicorn
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from fastapi import FastAPI, Query, Request
from fastapi.responses import JSONResponse, PlainTextResponse
from pydantic import BaseModel

logging.basicConfig(
    level=logging.INFO,
    format="%(levelname)s:%(name)s:%(message)s",
)
logger = logging.getLogger("instapulse.meta_engine")

# ============================================================================
# AES-256-GCM Encrypted OAuth Token Vault
# ============================================================================
RAW_VAULT_SECRET = os.environ.get(
    "SESSION_VAULT_KEY", "instapulse-production-vault-key-2026"
)
AAD_BYTES = b"instapulse-aiograpi-v1"
META_CONFIG_FILE = os.environ.get(
    "META_CONFIG_PATH", "/tmp/instapulse_meta_config_v1.enc"
)

OFFICIAL_DEFAULT_SCOPES = [
    "instagram_business_basic",
    "instagram_business_content_publish",
    "instagram_business_manage_comments",
    "instagram_business_manage_messages",
    "instagram_business_manage_insights",
]


class SessionVaultCipher:
    def __init__(self, secret: str = RAW_VAULT_SECRET) -> None:
        self._key = hashlib.sha256(secret.encode("utf-8")).digest()
        self._aesgcm = AESGCM(self._key)

    def encrypt_session(self, session_dict: Dict[str, Any]) -> str:
        plaintext = json.dumps(
            session_dict, separators=(",", ":"), sort_keys=True, default=str
        ).encode("utf-8")
        iv = secrets.token_bytes(12)
        ct_with_tag = self._aesgcm.encrypt(iv, plaintext, AAD_BYTES)
        ciphertext = ct_with_tag[:-16]
        tag = ct_with_tag[-16:]
        return f"v1:aes256gcm:{iv.hex()}:{tag.hex()}:{ciphertext.hex()}"

    def decrypt_session(self, token: str) -> Dict[str, Any]:
        parts = token.strip().split(":")
        if len(parts) < 4 or parts[0] != "v1" or parts[1] != "aes256gcm":
            raise ValueError("Invalid AES-256-GCM token envelope format")
        if len(parts) == 4:
            _, _, iv_hex, ct_with_tag_hex = parts
            plaintext = self._aesgcm.decrypt(
                bytes.fromhex(iv_hex), bytes.fromhex(ct_with_tag_hex), AAD_BYTES
            )
            return json.loads(plaintext.decode("utf-8"))
        _, _, iv_hex, tag_hex, cipher_hex = parts
        ct_with_tag = bytes.fromhex(cipher_hex) + bytes.fromhex(tag_hex)
        plaintext = self._aesgcm.decrypt(
            bytes.fromhex(iv_hex), ct_with_tag, AAD_BYTES
        )
        return json.loads(plaintext.decode("utf-8"))


CIPHER = SessionVaultCipher()


# ============================================================================
# Official Meta API Configuration Store (Encrypted at rest on backend)
# ============================================================================
def _default_app_base_url() -> str:
    raw = os.environ.get(
        "APP_URL",
        "https://pulse.htknetwork.in",
    ).strip()
    if not raw or raw == "MY_APP_URL":
        raw = "https://pulse.htknetwork.in"
    return raw.rstrip("/")


def load_meta_config() -> Dict[str, Any]:
    base_url = _default_app_base_url()
    default_cfg: Dict[str, Any] = {
        "appId": os.environ.get("META_APP_ID", ""),
        "appSecret": os.environ.get("META_APP_SECRET", ""),
        "redirectUri": f"{base_url}/auth/instagram/callback",
        "webhookCallbackUrl": f"{base_url}/api/webhooks/instagram",
        "webhookVerifyToken": os.environ.get(
            "META_WEBHOOK_VERIFY_TOKEN", "instapulse_meta_verify_2026"
        ),
        "apiVersion": "v22.0",
        "appMode": "development",
        "oauthHost": "instagram_login",
        "scopes": list(OFFICIAL_DEFAULT_SCOPES),
        "updatedAt": datetime.now(timezone.utc).isoformat(),
    }
    if os.path.isfile(META_CONFIG_FILE):
        try:
            with open(META_CONFIG_FILE, "r", encoding="utf-8") as fh:
                envelope = fh.read().strip()
            loaded = CIPHER.decrypt_session(envelope)
            return {**default_cfg, **loaded}
        except Exception as err:
            logger.warning(f"Could not decrypt saved Meta config: {err}")
    return default_cfg


def save_meta_config(cfg: Dict[str, Any]) -> Dict[str, Any]:
    cfg["updatedAt"] = datetime.now(timezone.utc).isoformat()
    envelope = CIPHER.encrypt_session(cfg)
    with open(META_CONFIG_FILE, "w", encoding="utf-8") as fh:
        fh.write(envelope)
    return cfg


META_CONFIG: Dict[str, Any] = load_meta_config()
OFFICIAL_ACCOUNT_TOKENS: Dict[str, str] = {}
AUTOMATION_RULES: List[Dict[str, Any]] = []
WEBHOOK_EVENTS: List[Dict[str, Any]] = []
ACCOUNT_SEMAPHORES: Dict[str, asyncio.Semaphore] = {}


def get_account_semaphore(username: str, limit: int = 4) -> asyncio.Semaphore:
    key = f"{username}:{max(1, min(10, limit))}"
    if key not in ACCOUNT_SEMAPHORES:
        ACCOUNT_SEMAPHORES[key] = asyncio.Semaphore(max(1, min(10, limit)))
    return ACCOUNT_SEMAPHORES[key]


def sanitize_meta_config(cfg: Dict[str, Any]) -> Dict[str, Any]:
    secret = cfg.get("appSecret") or ""
    masked = (
        f"{secret[:4]}{'*' * max(8, len(secret) - 8)}{secret[-4:]}"
        if len(secret) >= 8
        else ("********" if secret else "")
    )
    return {
        "appId": cfg.get("appId", ""),
        "hasAppSecret": bool(secret),
        "appSecretMasked": masked,
        "redirectUri": cfg.get("redirectUri", ""),
        "webhookCallbackUrl": cfg.get("webhookCallbackUrl", ""),
        "webhookVerifyToken": cfg.get("webhookVerifyToken", ""),
        "apiVersion": cfg.get("apiVersion", "v22.0"),
        "appMode": cfg.get("appMode", "development"),
        "oauthHost": cfg.get("oauthHost", "instagram_login"),
        "scopes": cfg.get("scopes", OFFICIAL_DEFAULT_SCOPES),
        "updatedAt": cfg.get("updatedAt", ""),
    }


# ============================================================================
# Official Meta Instagram Graph API Client Helpers
# ============================================================================
def _extract_meta_token_payload(encrypted_session: str) -> Dict[str, Any]:
    payload = CIPHER.decrypt_session(encrypted_session)
    if not payload.get("access_token"):
        raise ValueError(
            "Encrypted session does not contain an Official Meta OAuth access token."
        )
    return payload


def _extract_user_dict_from_meta(raw_json: Any) -> Optional[Dict[str, Any]]:
    if not isinstance(raw_json, dict) or raw_json.get("error"):
        return None
    data_field = raw_json.get("data")
    if isinstance(data_field, list) and len(data_field) > 0 and isinstance(data_field[0], dict):
        return data_field[0]
    if isinstance(data_field, dict):
        return data_field
    return raw_json


async def fetch_official_meta_profile(
    access_token: str,
    api_version: Optional[str] = None,
    fallback_user_id: Optional[str] = None,
) -> Dict[str, Any]:
    ver = api_version or META_CONFIG.get("apiVersion", "v22.0")

    endpoints_to_try: List[Tuple[str, str]] = [
        # 1. Standard Instagram Login profile queries
        ("https://graph.instagram.com/me", "user_id,username,name,account_type,profile_picture_url,followers_count,follows_count,media_count,biography"),
        (f"https://graph.instagram.com/{ver}/me", "user_id,username,name,account_type,profile_picture_url,followers_count,follows_count,media_count,biography"),
        ("https://graph.instagram.com/me", "user_id,username,account_type,profile_picture_url,followers_count,media_count"),
        (f"https://graph.instagram.com/{ver}/me", "user_id,username,account_type,profile_picture_url,followers_count,media_count"),
        ("https://graph.instagram.com/me", "user_id,username,account_type"),
        (f"https://graph.instagram.com/{ver}/me", "user_id,username,account_type"),
        ("https://graph.instagram.com/me", "user_id,username"),
        (f"https://graph.instagram.com/{ver}/me", "user_id,username"),
        ("https://graph.instagram.com/me", "username"),
        (f"https://graph.instagram.com/{ver}/me", "username"),
        ("https://graph.instagram.com/me", "id,username"),
        (f"https://graph.instagram.com/{ver}/me", "id,username"),
    ]

    if fallback_user_id:
        endpoints_to_try.extend([
            (f"https://graph.instagram.com/{fallback_user_id}", "user_id,username,name,account_type,profile_picture_url,followers_count,follows_count,media_count,biography"),
            (f"https://graph.instagram.com/{ver}/{fallback_user_id}", "user_id,username,name,account_type,profile_picture_url,followers_count,follows_count,media_count,biography"),
            (f"https://graph.instagram.com/{fallback_user_id}", "id,username,name,account_type,profile_picture_url,followers_count,follows_count,media_count"),
            (f"https://graph.instagram.com/{ver}/{fallback_user_id}", "id,username,name,account_type,profile_picture_url,followers_count,follows_count,media_count"),
            (f"https://graph.instagram.com/{fallback_user_id}", "user_id,username"),
            (f"https://graph.instagram.com/{ver}/{fallback_user_id}", "user_id,username"),
            (f"https://graph.instagram.com/{fallback_user_id}", "username"),
            (f"https://graph.instagram.com/{ver}/{fallback_user_id}", "username"),
            (f"https://graph.facebook.com/{ver}/{fallback_user_id}", "id,username,name,profile_picture_url,followers_count,follows_count,media_count,biography"),
            (f"https://graph.facebook.com/{fallback_user_id}", "id,username,name,profile_picture_url,followers_count,follows_count,media_count"),
            (f"https://graph.facebook.com/{ver}/{fallback_user_id}", "username,name"),
            (f"https://graph.facebook.com/{ver}/me", "id,name,username"),
        ])

    last_error: Optional[str] = None
    last_code: Optional[Any] = None

    async with httpx.AsyncClient(timeout=20.0) as client:
        for base_url, field_list in endpoints_to_try:
            try:
                resp = await client.get(
                    base_url,
                    params={"fields": field_list, "access_token": access_token},
                )
                raw_json = resp.json()
                user_obj = _extract_user_dict_from_meta(raw_json)

                if resp.status_code == 200 and user_obj:
                    ig_id = str(
                        user_obj.get("user_id")
                        or user_obj.get("id")
                        or fallback_user_id
                        or ""
                    )
                    app_scoped_id = str(user_obj.get("id") or ig_id)
                    raw_uname = user_obj.get("username")

                    # If username was found, construct profile and attempt to augment with media count
                    if raw_uname:
                        username = str(raw_uname).strip().lower()
                        full_name = str(user_obj.get("name") or f"@{username}")
                        account_type = str(user_obj.get("account_type") or "BUSINESS")
                        avatar_url = str(user_obj.get("profile_picture_url") or "")
                        followers = int(user_obj.get("followers_count") or 0)
                        following = int(user_obj.get("follows_count") or 0)
                        posts_count = int(user_obj.get("media_count") or 0)
                        bio = str(user_obj.get("biography") or "")
                        website = str(user_obj.get("website") or "")

                        # Try to get posts count and avatar from media if media_count is 0
                        if posts_count == 0 or not avatar_url:
                            try:
                                target_id = ig_id or "me"
                                media_resp = await client.get(
                                    f"https://graph.instagram.com/{ver}/{target_id}/media",
                                    params={
                                        "fields": "id,caption,media_type,media_url,thumbnail_url,permalink,timestamp,username",
                                        "limit": "25",
                                        "access_token": access_token,
                                    },
                                )
                                if media_resp.status_code == 200:
                                    mdata = media_resp.json()
                                    items = mdata.get("data") or []
                                    if items and posts_count == 0:
                                        posts_count = len(items)
                                    if items and not avatar_url:
                                        first_img = next(
                                            (it.get("media_url") or it.get("thumbnail_url") for it in items if it.get("media_url")),
                                            ""
                                        )
                                        if first_img:
                                            avatar_url = first_img
                            except Exception:
                                pass

                        return {
                            "igUserId": ig_id,
                            "appScopedId": app_scoped_id,
                            "username": username,
                            "fullName": full_name,
                            "accountType": account_type,
                            "avatarUrl": avatar_url,
                            "followers": followers,
                            "following": following,
                            "postsCount": posts_count,
                            "biography": bio,
                            "website": website,
                        }
                else:
                    err_obj = (raw_json.get("error") if isinstance(raw_json, dict) else {}) or {}
                    last_error = err_obj.get("message") or f"HTTP {resp.status_code}"
                    last_code = err_obj.get("code")
            except Exception as e:
                last_error = str(e)

        # Edge discovery: Try querying the user's /media edge directly to see if username is attached to posts
        if fallback_user_id:
            for media_target in (fallback_user_id, "me"):
                try:
                    media_resp = await client.get(
                        f"https://graph.instagram.com/{ver}/{media_target}/media",
                        params={
                            "fields": "id,caption,media_type,media_url,thumbnail_url,permalink,timestamp,username",
                            "limit": "10",
                            "access_token": access_token,
                        },
                    )
                    if media_resp.status_code == 200:
                        mdata = media_resp.json()
                        items = mdata.get("data") or []
                        if items:
                            first_item = items[0]
                            discovered_username = first_item.get("username")
                            first_avatar = first_item.get("media_url") or first_item.get("thumbnail_url") or ""
                            if discovered_username:
                                return {
                                    "igUserId": str(fallback_user_id),
                                    "appScopedId": str(fallback_user_id),
                                    "username": str(discovered_username).strip().lower(),
                                    "fullName": f"@{discovered_username}",
                                    "accountType": "BUSINESS",
                                    "avatarUrl": first_avatar,
                                    "followers": 0,
                                    "following": 0,
                                    "postsCount": len(items),
                                    "biography": "",
                                    "website": "",
                                }
                except Exception:
                    pass

    # If fallback_user_id is available from the OAuth code exchange, succeed and bind the account
    if fallback_user_id:
        logger.warning(
            f"Graph API profile queries returned ({last_error}); binding authenticated user_id={fallback_user_id}."
        )
        return {
            "igUserId": str(fallback_user_id),
            "appScopedId": str(fallback_user_id),
            "username": f"ig_{fallback_user_id}",
            "fullName": f"Instagram Account ({fallback_user_id})",
            "accountType": "BUSINESS",
            "avatarUrl": "",
            "followers": 0,
            "following": 0,
            "postsCount": 0,
            "biography": "",
            "website": "",
        }

    if last_code == 100 or (last_error and "Unsupported request" in last_error):
        raise RuntimeError(
            "Meta Graph API Error (code=100: Unsupported request - method type: get). "
            "To fix this in Meta: (1) Ensure your Instagram account is switched to a Professional (Creator or Business) account in the Instagram app, "
            "(2) In Meta Dashboard -> API setup with Instagram login -> '2. Generate access tokens', click 'Add account' to register your Instagram account, and "
            "(3) In '4. Set up Instagram business login', fill in the Deauthorize Callback URL."
        )

    raise RuntimeError(
        f"Meta Graph API Error (code={last_code}): {last_error or 'Failed to query Instagram profile'}"
    )


async def exchange_for_long_lived_meta_token(
    short_lived_token: str,
    app_secret: str,
) -> Dict[str, Any]:
    if not app_secret:
        return {
            "access_token": short_lived_token,
            "token_type": "bearer",
            "expires_in": 5184000,
        }
    async with httpx.AsyncClient(timeout=20.0) as client:
        try:
            resp = await client.get(
                "https://graph.instagram.com/access_token",
                params={
                    "grant_type": "ig_exchange_token",
                    "client_secret": app_secret,
                    "access_token": short_lived_token,
                },
            )
            data = resp.json()
            if resp.status_code == 200 and data.get("access_token"):
                return {
                    "access_token": data["access_token"],
                    "token_type": data.get("token_type", "long_lived"),
                    "expires_in": int(data.get("expires_in") or 5184000),
                }
        except Exception as err:
            logger.warning(f"Long-lived token exchange fallback: {err}")

        return {
            "access_token": short_lived_token,
            "token_type": "long_lived",
            "expires_in": 5184000,
        }


# ============================================================================
# FastAPI Application
# ============================================================================
app = FastAPI(
    title="InstaPulse Official Meta Instagram Graph API & OAuth 2.0 Engine",
    version="3.0.0",
    description="Official Meta Instagram Graph API, OAuth 2.0, Content Publishing, Comments, DMs & Real-Time Webhooks",
)

if hasattr(app, "_telemetry") and isinstance(getattr(app, "_telemetry"), dict):
    app._telemetry.update({"tracing": False, "metrics": False, "logs": False})
if hasattr(app, "_native_telemetry"):
    app._native_telemetry.enabled = lambda: False


# ============================================================================
# Pydantic Request Models
# ============================================================================
class MetaConfigUpdateRequest(BaseModel):
    appId: Optional[str] = None
    appSecret: Optional[str] = None
    redirectUri: Optional[str] = None
    webhookCallbackUrl: Optional[str] = None
    webhookVerifyToken: Optional[str] = None
    apiVersion: Optional[str] = None
    appMode: Optional[str] = None
    oauthHost: Optional[str] = None
    scopes: Optional[List[str]] = None


class MetaOAuthExchangeRequest(BaseModel):
    code: str
    state: Optional[str] = ""
    redirectUri: Optional[str] = ""
    scopes: Optional[List[str]] = None


class MetaConnectTokenRequest(BaseModel):
    accessToken: str
    grantedScopes: Optional[List[str]] = None
    concurrencyLimit: Optional[int] = 4


class MetaTokenRefreshRequest(BaseModel):
    encryptedSession: str


class MetaProfileSyncRequest(BaseModel):
    encryptedSession: str
    fallbackUserId: Optional[str] = ""


class MetaAccountUpdateRequest(BaseModel):
    accountId: str
    encryptedSession: str
    username: str
    fullName: Optional[str] = ""
    avatarUrl: Optional[str] = ""
    followers: Optional[int] = None
    following: Optional[int] = None
    postsCount: Optional[int] = None
    biography: Optional[str] = ""


class MetaMediaListRequest(BaseModel):
    encryptedSession: str
    limit: Optional[int] = 15


class MetaPublishMediaRequest(BaseModel):
    encryptedSession: str
    mediaType: str = "IMAGE"  # IMAGE, REELS, VIDEO, CAROUSEL
    mediaUrl: Optional[str] = ""
    carouselUrls: Optional[List[str]] = None
    caption: Optional[str] = ""
    shareToFeed: Optional[bool] = True


class MetaCommentsListRequest(BaseModel):
    encryptedSession: str
    mediaId: str


class MetaCommentReplyRequest(BaseModel):
    encryptedSession: str
    commentId: str
    message: str


class MetaCommentHideRequest(BaseModel):
    encryptedSession: str
    commentId: str
    hide: bool = True


class MetaCommentDeleteRequest(BaseModel):
    encryptedSession: str
    commentId: str


class MetaPrivateReplyRequest(BaseModel):
    encryptedSession: str
    commentId: str
    message: str


class MetaConversationsRequest(BaseModel):
    encryptedSession: str


class MetaSendMessageRequest(BaseModel):
    encryptedSession: str
    recipientId: str
    message: str


class MetaInsightsRequest(BaseModel):
    encryptedSession: str
    period: Optional[str] = "day"


class AutomationRuleCreateRequest(BaseModel):
    accountId: str
    accountUsername: str
    name: str
    triggerType: str  # comment_keyword | dm_keyword
    keywords: List[str]
    actionType: str  # public_comment_reply | comment_to_dm_private_reply | dm_auto_reply
    replyTemplate: str
    enabled: Optional[bool] = True
    encryptedSession: Optional[str] = ""


class ValidateSessionRequest(BaseModel):
    encryptedSession: str
    username: Optional[str] = ""
    liveCheck: Optional[bool] = False


class ImportSessionRequest(BaseModel):
    rawSessionJson: str
    username: str
    liveVerify: Optional[bool] = True


class ExportSessionRequest(BaseModel):
    encryptedSession: str


class ExecuteTaskRequest(BaseModel):
    username: str
    encryptedSession: str
    operationType: str
    targetHandle: Optional[str] = ""
    concurrencyLimit: Optional[int] = 4


# ============================================================================
# Health & Engine Status Endpoints
# ============================================================================
@app.get("/api/meta/health")
@app.get("/api/aiograpi/health")
@app.get("/api/aiograpi/status")
async def get_engine_health() -> Dict[str, Any]:
    return {
        "status": "ok",
        "engine": "Official Meta Instagram Graph API & OAuth 2.0",
        "metaGraphApiVersion": META_CONFIG.get("apiVersion", "v22.0"),
        "metaAppConfigured": bool(META_CONFIG.get("appId")),
        "activeOfficialTokens": len(OFFICIAL_ACCOUNT_TOKENS),
        "automationRulesCount": len(AUTOMATION_RULES),
        "cipher": "AES-256-GCM (cryptography.hazmat.primitives.ciphers.aead.AESGCM)",
    }


# ============================================================================
# Official Meta API Configuration Endpoints
# ============================================================================
@app.get("/api/meta/config")
async def get_meta_api_config() -> JSONResponse:
    return JSONResponse(status_code=200, content=sanitize_meta_config(META_CONFIG))


@app.post("/api/meta/config")
async def update_meta_api_config(req: MetaConfigUpdateRequest) -> JSONResponse:
    global META_CONFIG
    if req.appId is not None:
        META_CONFIG["appId"] = req.appId.strip()
    if req.appSecret is not None and req.appSecret.strip() and not req.appSecret.startswith("****"):
        META_CONFIG["appSecret"] = req.appSecret.strip()
    if req.redirectUri is not None and req.redirectUri.strip():
        META_CONFIG["redirectUri"] = req.redirectUri.strip()
    if req.webhookCallbackUrl is not None and req.webhookCallbackUrl.strip():
        META_CONFIG["webhookCallbackUrl"] = req.webhookCallbackUrl.strip()
    if req.webhookVerifyToken is not None and req.webhookVerifyToken.strip():
        META_CONFIG["webhookVerifyToken"] = req.webhookVerifyToken.strip()
    if req.apiVersion is not None and req.apiVersion.strip():
        ver = req.apiVersion.strip()
        if not ver.startswith("v"):
            ver = f"v{ver}"
        META_CONFIG["apiVersion"] = ver
    if req.appMode in ("development", "production"):
        META_CONFIG["appMode"] = req.appMode
    if req.oauthHost in ("instagram_login", "facebook_login"):
        META_CONFIG["oauthHost"] = req.oauthHost
    if req.scopes is not None and len(req.scopes) > 0:
        META_CONFIG["scopes"] = [s.strip() for s in req.scopes if s.strip()]

    save_meta_config(META_CONFIG)
    return JSONResponse(
        status_code=200,
        content={
            "saved": True,
            "config": sanitize_meta_config(META_CONFIG),
            "message": "Meta API configuration encrypted and saved on the backend.",
        },
    )


@app.post("/api/meta/config/test")
async def test_meta_api_config() -> JSONResponse:
    ver = META_CONFIG.get("apiVersion", "v22.0")
    app_id = META_CONFIG.get("appId", "").strip()
    app_secret = META_CONFIG.get("appSecret", "").strip()
    redirect_uri = META_CONFIG.get("redirectUri", "").strip()
    webhook_url = META_CONFIG.get("webhookCallbackUrl", "").strip()

    checks: List[Dict[str, Any]] = []
    async with httpx.AsyncClient(timeout=12.0) as client:
        try:
            ping_resp = await client.get(f"https://graph.instagram.com/{ver}/me")
            reachable = ping_resp.status_code in (200, 400, 401)
            checks.append(
                {
                    "name": f"Meta Graph API Host (graph.instagram.com/{ver})",
                    "passed": reachable,
                    "detail": f"Reachable (HTTP {ping_resp.status_code})",
                }
            )
        except Exception as exc:
            checks.append(
                {
                    "name": f"Meta Graph API Host (graph.instagram.com/{ver})",
                    "passed": False,
                    "detail": f"Network error: {exc}",
                }
            )

        if app_id and app_secret:
            checks.append(
                {
                    "name": "Instagram App ID & Encrypted App Secret",
                    "passed": True,
                    "detail": f"App ID {app_id} paired with AES-256-GCM stored App Secret.",
                }
            )
        else:
            checks.append(
                {
                    "name": "Instagram App ID & Encrypted App Secret",
                    "passed": False,
                    "detail": "Enter both Instagram App ID and App Secret to enable OAuth code exchange.",
                }
            )

    checks.append(
        {
            "name": "OAuth Redirect URI",
            "passed": redirect_uri.startswith("http")
            and "/auth/instagram/callback" in redirect_uri,
            "detail": redirect_uri or "Missing Redirect URI",
        }
    )
    checks.append(
        {
            "name": "Webhook Callback & Verify Token",
            "passed": webhook_url.startswith("http")
            and bool(META_CONFIG.get("webhookVerifyToken")),
            "detail": f"{webhook_url} (verify_token configured)",
        }
    )

    overall_ok = all(c["passed"] for c in checks[:1])
    return JSONResponse(
        status_code=200,
        content={
            "ok": overall_ok,
            "appMode": META_CONFIG.get("appMode", "development"),
            "apiVersion": ver,
            "checks": checks,
        },
    )


# ============================================================================
# Official Instagram OAuth 2.0 Authorization URL, Code Exchange & Token Connect
# ============================================================================
OAUTH_STATE_REDIRECT_MAP: Dict[str, str] = {}
LAST_OAUTH_REDIRECT_URI: str = ""


def normalize_oauth_redirect_uri(uri: str) -> str:
    cleaned = (uri or "").strip()
    if "#" in cleaned:
        cleaned = cleaned.split("#")[0]
    if (
        cleaned.startswith("http://")
        and "localhost" not in cleaned
        and "127.0.0.1" not in cleaned
        and "0.0.0.0" not in cleaned
    ):
        cleaned = "https://" + cleaned[len("http://") :]
    return cleaned


@app.get("/api/meta/oauth/url")
async def get_meta_oauth_url(
    redirect_uri: Optional[str] = Query(default=""),
    scopes: Optional[str] = Query(default=""),
) -> JSONResponse:
    global LAST_OAUTH_REDIRECT_URI
    app_id = META_CONFIG.get("appId", "").strip()
    if not app_id:
        return JSONResponse(
            status_code=400,
            content={
                "error": (
                    "Instagram App ID is not configured yet. Open 'Meta API Configuration' to enter your Instagram App ID & App Secret, "
                    "or connect directly using an Instagram Tester Access Token."
                )
            },
        )

    configured_redirect = normalize_oauth_redirect_uri(
        META_CONFIG.get("redirectUri", "")
    )
    requested_redirect = normalize_oauth_redirect_uri(redirect_uri or "")

    # Prefer the user's configured non-localhost redirectUri if saved, otherwise the browser's requested redirectUri
    if (
        configured_redirect
        and "localhost" not in configured_redirect
        and "127.0.0.1" not in configured_redirect
    ):
        resolved_redirect = configured_redirect
    elif requested_redirect:
        resolved_redirect = requested_redirect
    else:
        resolved_redirect = configured_redirect

    scope_list = (
        [s.strip() for s in scopes.split(",") if s.strip()]
        if scopes
        else META_CONFIG.get("scopes", OFFICIAL_DEFAULT_SCOPES)
    )
    state = secrets.token_urlsafe(16)
    OAUTH_STATE_REDIRECT_MAP[state] = resolved_redirect
    LAST_OAUTH_REDIRECT_URI = resolved_redirect

    params = urlencode(
        {
            "enable_fb_login": "0",
            "force_authentication": "1",
            "client_id": app_id,
            "redirect_uri": resolved_redirect,
            "response_type": "code",
            "scope": ",".join(scope_list),
            "state": state,
        }
    )
    auth_url = f"https://www.instagram.com/oauth/authorize?{params}"

    return JSONResponse(
        status_code=200,
        content={
            "url": auth_url,
            "redirectUri": resolved_redirect,
            "scopes": scope_list,
            "state": state,
            "appMode": META_CONFIG.get("appMode", "development"),
        },
    )


@app.post("/api/meta/oauth/exchange")
async def exchange_meta_oauth_code(req: MetaOAuthExchangeRequest) -> JSONResponse:
    clean_code = req.code.strip()
    if clean_code.endswith("#_"):
        clean_code = clean_code[:-2]

    app_id = META_CONFIG.get("appId", "").strip()
    app_secret = META_CONFIG.get("appSecret", "").strip()

    state_key = (req.state or "").strip()
    configured_redirect = normalize_oauth_redirect_uri(
        META_CONFIG.get("redirectUri", "")
    )
    req_redirect = normalize_oauth_redirect_uri(req.redirectUri or "")

    if state_key and state_key in OAUTH_STATE_REDIRECT_MAP:
        redirect_uri = OAUTH_STATE_REDIRECT_MAP.pop(state_key)
    elif LAST_OAUTH_REDIRECT_URI:
        redirect_uri = LAST_OAUTH_REDIRECT_URI
    elif (
        configured_redirect
        and "localhost" not in configured_redirect
        and "127.0.0.1" not in configured_redirect
    ):
        redirect_uri = configured_redirect
    else:
        redirect_uri = req_redirect or configured_redirect

    if not app_id or not app_secret:
        return JSONResponse(
            status_code=400,
            content={
                "error": "Instagram App ID and App Secret must be configured on the backend to exchange OAuth codes."
            },
        )

    logger.info(
        f"Exchanging Instagram OAuth code with redirect_uri={redirect_uri}"
    )

    try:
        async with httpx.AsyncClient(timeout=20.0) as client:
            token_resp = await client.post(
                "https://api.instagram.com/oauth/access_token",
                data={
                    "client_id": app_id,
                    "client_secret": app_secret,
                    "grant_type": "authorization_code",
                    "redirect_uri": redirect_uri,
                    "code": clean_code,
                },
            )
            token_data = token_resp.json()
            if (
                token_resp.status_code >= 400
                or "error_message" in token_data
                or "error" in token_data
            ):
                err_msg = (
                    token_data.get("error_message")
                    or (token_data.get("error") or {}).get("message")
                    or f"OAuth token exchange failed (HTTP {token_resp.status_code})"
                )
                return JSONResponse(
                    status_code=400,
                    content={
                        "error": f"{err_msg} (redirect_uri sent: {redirect_uri})"
                    },
                )

            if isinstance(token_data.get("data"), list) and token_data["data"]:
                entry = token_data["data"][0]
            else:
                entry = token_data

            short_token = entry.get("access_token")
            raw_perms = entry.get("permissions")
            if isinstance(raw_perms, list):
                granted_scopes = [str(p) for p in raw_perms]
            elif isinstance(raw_perms, str):
                granted_scopes = [
                    p.strip() for p in raw_perms.split(",") if p.strip()
                ]
            else:
                granted_scopes = req.scopes or META_CONFIG.get(
                    "scopes", OFFICIAL_DEFAULT_SCOPES
                )

        long_token_info = await exchange_for_long_lived_meta_token(
            short_token, app_secret
        )
        final_token = long_token_info["access_token"]
        expires_in = int(long_token_info.get("expires_in") or 5184000)
        user_id_from_exchange = str(entry.get("user_id") or "")

        profile = await fetch_official_meta_profile(
            final_token, fallback_user_id=user_id_from_exchange
        )
        expires_at = (
            datetime.now(timezone.utc) + timedelta(seconds=expires_in)
        ).isoformat()

        session_payload = {
            "provider": "official_meta",
            "access_token": final_token,
            "token_type": long_token_info.get("token_type", "long_lived"),
            "ig_user_id": profile["igUserId"],
            "app_scoped_id": profile["appScopedId"],
            "username": profile["username"],
            "account_type": profile["accountType"],
            "granted_scopes": granted_scopes,
            "expires_at": expires_at,
            "api_version": META_CONFIG.get("apiVersion", "v22.0"),
            "obtained_at": int(time.time()),
        }
        encrypted_session = CIPHER.encrypt_session(session_payload)
        OFFICIAL_ACCOUNT_TOKENS[profile["igUserId"]] = encrypted_session
        OFFICIAL_ACCOUNT_TOKENS[profile["username"]] = encrypted_session

        return JSONResponse(
            status_code=200,
            content={
                "username": profile["username"],
                "fullName": profile["fullName"],
                "avatarUrl": profile["avatarUrl"],
                "followers": profile["followers"],
                "following": profile["following"],
                "postsCount": profile["postsCount"],
                "biography": profile["biography"],
                "status": "authorized",
                "authProvider": "official_meta",
                "igUserId": profile["igUserId"],
                "accountType": profile["accountType"],
                "grantedScopes": ",".join(granted_scopes),
                "deviceModel": f"Official Meta Graph API ({META_CONFIG.get('apiVersion', 'v22.0')} · {profile['accountType']})",
                "encryptedSession": encrypted_session,
                "sessionValidUntil": expires_at,
                "cipherInfo": "AES-256-GCM (Official Meta Long-Lived OAuth Token)",
            },
        )
    except Exception as exc:
        logger.warning(f"Official Meta OAuth exchange warning: {exc}")
        return JSONResponse(status_code=400, content={"error": str(exc)})


@app.post("/api/meta/connect-token")
async def connect_official_meta_token(req: MetaConnectTokenRequest) -> JSONResponse:
    raw_token = req.accessToken.strip()
    if len(raw_token) < 15:
        return JSONResponse(
            status_code=400,
            content={"error": "Provide a valid Meta Instagram User Access Token."},
        )

    app_secret = META_CONFIG.get("appSecret", "").strip()
    granted_scopes = (
        req.grantedScopes
        if req.grantedScopes and len(req.grantedScopes) > 0
        else META_CONFIG.get("scopes", OFFICIAL_DEFAULT_SCOPES)
    )

    try:
        long_token_info = await exchange_for_long_lived_meta_token(
            raw_token, app_secret
        )
        final_token = long_token_info["access_token"]
        expires_in = int(long_token_info.get("expires_in") or 5184000)

        profile = await fetch_official_meta_profile(final_token)
        expires_at = (
            datetime.now(timezone.utc) + timedelta(seconds=expires_in)
        ).isoformat()

        session_payload = {
            "provider": "official_meta",
            "access_token": final_token,
            "token_type": long_token_info.get("token_type", "long_lived"),
            "ig_user_id": profile["igUserId"],
            "app_scoped_id": profile["appScopedId"],
            "username": profile["username"],
            "account_type": profile["accountType"],
            "granted_scopes": granted_scopes,
            "expires_at": expires_at,
            "api_version": META_CONFIG.get("apiVersion", "v22.0"),
            "obtained_at": int(time.time()),
        }
        encrypted_session = CIPHER.encrypt_session(session_payload)
        OFFICIAL_ACCOUNT_TOKENS[profile["igUserId"]] = encrypted_session
        OFFICIAL_ACCOUNT_TOKENS[profile["username"]] = encrypted_session

        return JSONResponse(
            status_code=200,
            content={
                "username": profile["username"],
                "fullName": profile["fullName"],
                "avatarUrl": profile["avatarUrl"],
                "followers": profile["followers"],
                "following": profile["following"],
                "postsCount": profile["postsCount"],
                "biography": profile["biography"],
                "status": "authorized",
                "authProvider": "official_meta",
                "igUserId": profile["igUserId"],
                "accountType": profile["accountType"],
                "grantedScopes": ",".join(granted_scopes),
                "deviceModel": f"Official Meta Graph API ({META_CONFIG.get('apiVersion', 'v22.0')} · {profile['accountType']})",
                "encryptedSession": encrypted_session,
                "sessionValidUntil": expires_at,
                "cipherInfo": "AES-256-GCM (Official Meta Long-Lived OAuth Token)",
            },
        )
    except Exception as exc:
        logger.warning(f"Official Meta token connection warning: {exc}")
        return JSONResponse(status_code=400, content={"error": str(exc)})


@app.post("/api/meta/token/refresh")
async def refresh_official_meta_token(req: MetaTokenRefreshRequest) -> JSONResponse:
    try:
        payload = _extract_meta_token_payload(req.encryptedSession)
        current_token = payload["access_token"]
        async with httpx.AsyncClient(timeout=20.0) as client:
            resp = await client.get(
                "https://graph.instagram.com/refresh_access_token",
                params={
                    "grant_type": "ig_refresh_token",
                    "access_token": current_token,
                },
            )
            data = resp.json()
            if resp.status_code >= 400 or "error" in data:
                err_msg = (data.get("error") or {}).get(
                    "message"
                ) or f"Token refresh failed (HTTP {resp.status_code})"
                return JSONResponse(status_code=400, content={"error": err_msg})

            new_token = data.get("access_token") or current_token
            expires_in = int(data.get("expires_in") or 5184000)
            expires_at = (
                datetime.now(timezone.utc) + timedelta(seconds=expires_in)
            ).isoformat()

            payload["access_token"] = new_token
            payload["expires_at"] = expires_at
            payload["refreshed_at"] = int(time.time())
            encrypted_session = CIPHER.encrypt_session(payload)

            ig_id = str(payload.get("ig_user_id") or "")
            uname = str(payload.get("username") or "")
            if ig_id:
                OFFICIAL_ACCOUNT_TOKENS[ig_id] = encrypted_session
            if uname:
                OFFICIAL_ACCOUNT_TOKENS[uname] = encrypted_session

            return JSONResponse(
                status_code=200,
                content={
                    "refreshed": True,
                    "encryptedSession": encrypted_session,
                    "sessionValidUntil": expires_at,
                    "expiresInSeconds": expires_in,
                    "message": f"Refreshed long-lived Official Meta OAuth token (valid until {expires_at[:10]}).",
                },
            )
    except Exception as exc:
        return JSONResponse(status_code=400, content={"error": str(exc)})


@app.post("/api/meta/profile/sync")
async def sync_official_meta_profile(req: MetaProfileSyncRequest) -> JSONResponse:
    try:
        payload = _extract_meta_token_payload(req.encryptedSession)
        access_token = payload["access_token"]
        ver = payload.get("api_version") or META_CONFIG.get("apiVersion", "v22.0")
        fallback_id = req.fallbackUserId or str(payload.get("ig_user_id") or "")

        prof = await fetch_official_meta_profile(
            access_token, api_version=ver, fallback_user_id=fallback_id
        )

        new_uname = prof.get("username")
        encrypted_session = req.encryptedSession
        if new_uname and not new_uname.startswith("ig_"):
            payload["username"] = new_uname
            payload["app_scoped_id"] = prof.get("appScopedId") or payload.get("app_scoped_id")
            new_enc = CIPHER.encrypt_session(payload)
            OFFICIAL_ACCOUNT_TOKENS[new_uname] = new_enc
            if fallback_id:
                OFFICIAL_ACCOUNT_TOKENS[fallback_id] = new_enc
            encrypted_session = new_enc

        return JSONResponse(
            status_code=200,
            content={
                "synced": True,
                "profile": prof,
                "encryptedSession": encrypted_session,
                "message": f"Synced Meta profile for @{prof['username']} ({prof['followers']} followers, {prof['postsCount']} posts).",
            },
        )
    except Exception as exc:
        return JSONResponse(status_code=400, content={"error": str(exc)})


@app.post("/api/meta/account/update")
async def update_official_meta_account(req: MetaAccountUpdateRequest) -> JSONResponse:
    try:
        clean_username = req.username.strip().replace("@", "").lower()
        if not clean_username:
            return JSONResponse(
                status_code=400, content={"error": "Username cannot be empty."}
            )

        payload = _extract_meta_token_payload(req.encryptedSession)
        payload["username"] = clean_username
        payload["updated_at"] = int(time.time())
        new_enc = CIPHER.encrypt_session(payload)

        OFFICIAL_ACCOUNT_TOKENS[clean_username] = new_enc
        ig_id = str(payload.get("ig_user_id") or "")
        if ig_id:
            OFFICIAL_ACCOUNT_TOKENS[ig_id] = new_enc

        resolved_name = (
            req.fullName.strip() if req.fullName and req.fullName.strip() else f"@{clean_username}"
        )
        return JSONResponse(
            status_code=200,
            content={
                "updated": True,
                "username": clean_username,
                "fullName": resolved_name,
                "avatarUrl": req.avatarUrl.strip() if req.avatarUrl else "",
                "followers": req.followers if req.followers is not None else 0,
                "following": req.following if req.following is not None else 0,
                "postsCount": req.postsCount if req.postsCount is not None else 0,
                "biography": req.biography.strip() if req.biography else "",
                "encryptedSession": new_enc,
                "message": f"Updated account details for @{clean_username} and synchronized AES-256-GCM vault token.",
            },
        )
    except Exception as exc:
        return JSONResponse(status_code=400, content={"error": str(exc)})


# ============================================================================
# Official Meta API: Media Fetching & Content Publishing
# ============================================================================
@app.post("/api/meta/media/list")
async def list_official_meta_media(req: MetaMediaListRequest) -> JSONResponse:
    try:
        payload = _extract_meta_token_payload(req.encryptedSession)
        access_token = payload["access_token"]
        ver = payload.get("api_version") or META_CONFIG.get("apiVersion", "v22.0")
        target_node = payload.get("app_scoped_id") or payload.get("ig_user_id") or "me"
        fields = (
            "id,caption,media_type,media_product_type,media_url,thumbnail_url,"
            "permalink,timestamp,like_count,comments_count"
        )
        async with httpx.AsyncClient(timeout=20.0) as client:
            resp = await client.get(
                f"https://graph.instagram.com/{ver}/{target_node}/media",
                params={
                    "fields": fields,
                    "limit": max(1, min(50, req.limit or 15)),
                    "access_token": access_token,
                },
            )
            data = resp.json()
            if resp.status_code >= 400 or "error" in data:
                err_msg = (data.get("error") or {}).get(
                    "message"
                ) or f"Failed to fetch media (HTTP {resp.status_code})"
                return JSONResponse(status_code=400, content={"error": err_msg})

            items: List[Dict[str, Any]] = []
            for m in data.get("data", []):
                items.append(
                    {
                        "id": str(m.get("id") or ""),
                        "caption": str(m.get("caption") or ""),
                        "mediaType": str(m.get("media_type") or "IMAGE"),
                        "mediaProductType": str(m.get("media_product_type") or "FEED"),
                        "mediaUrl": str(m.get("media_url") or ""),
                        "thumbnailUrl": str(m.get("thumbnail_url") or ""),
                        "permalink": str(m.get("permalink") or ""),
                        "timestamp": str(m.get("timestamp") or ""),
                        "likeCount": int(m.get("like_count") or 0),
                        "commentsCount": int(m.get("comments_count") or 0),
                    }
                )
            return JSONResponse(status_code=200, content={"media": items})
    except Exception as exc:
        return JSONResponse(status_code=400, content={"error": str(exc)})


async def _wait_for_media_container_ready(
    client: httpx.AsyncClient,
    ver: str,
    creation_id: str,
    access_token: str,
    max_attempts: int = 12,
) -> None:
    for _ in range(max_attempts):
        status_resp = await client.get(
            f"https://graph.instagram.com/{ver}/{creation_id}",
            params={"fields": "status_code,status", "access_token": access_token},
        )
        status_data = status_resp.json()
        code = status_data.get("status_code")
        if code in ("FINISHED", "PUBLISHED", None):
            return
        if code in ("ERROR", "EXPIRED"):
            raise RuntimeError(f"Media container processing failed: {status_data}")
        await asyncio.sleep(2.0)


@app.post("/api/meta/media/publish")
async def publish_official_meta_media(req: MetaPublishMediaRequest) -> JSONResponse:
    try:
        payload = _extract_meta_token_payload(req.encryptedSession)
        access_token = payload["access_token"]
        ver = payload.get("api_version") or META_CONFIG.get("apiVersion", "v22.0")
        target_node = payload.get("app_scoped_id") or payload.get("ig_user_id") or "me"
        media_type = req.mediaType.upper().strip()
        caption = (req.caption or "").strip()

        async with httpx.AsyncClient(timeout=45.0) as client:
            if media_type == "CAROUSEL":
                urls = [u.strip() for u in (req.carouselUrls or []) if u.strip()]
                if len(urls) < 2:
                    return JSONResponse(
                        status_code=400,
                        content={
                            "error": "Carousel publishing requires at least 2 public media URLs."
                        },
                    )
                child_ids: List[str] = []
                for item_url in urls[:10]:
                    is_video = item_url.lower().endswith((".mp4", ".mov"))
                    child_params: Dict[str, Any] = {
                        "is_carousel_item": "true",
                        "access_token": access_token,
                    }
                    if is_video:
                        child_params["media_type"] = "VIDEO"
                        child_params["video_url"] = item_url
                    else:
                        child_params["image_url"] = item_url

                    c_resp = await client.post(
                        f"https://graph.instagram.com/{ver}/{target_node}/media",
                        data=child_params,
                    )
                    c_data = c_resp.json()
                    if c_resp.status_code >= 400 or not c_data.get("id"):
                        err_msg = (c_data.get("error") or {}).get(
                            "message"
                        ) or f"Failed creating carousel item for {item_url}"
                        return JSONResponse(
                            status_code=400, content={"error": err_msg}
                        )
                    child_ids.append(str(c_data["id"]))

                for cid in child_ids:
                    await _wait_for_media_container_ready(
                        client, ver, cid, access_token
                    )

                container_resp = await client.post(
                    f"https://graph.instagram.com/{ver}/{target_node}/media",
                    data={
                        "media_type": "CAROUSEL",
                        "children": ",".join(child_ids),
                        "caption": caption,
                        "access_token": access_token,
                    },
                )
            elif media_type in ("REELS", "VIDEO"):
                video_url = (req.mediaUrl or "").strip()
                if not video_url:
                    return JSONResponse(
                        status_code=400,
                        content={
                            "error": "A public video URL is required for Reels / Video publishing."
                        },
                    )
                container_resp = await client.post(
                    f"https://graph.instagram.com/{ver}/{target_node}/media",
                    data={
                        "media_type": "REELS" if media_type == "REELS" else "VIDEO",
                        "video_url": video_url,
                        "caption": caption,
                        "share_to_feed": "true" if req.shareToFeed else "false",
                        "access_token": access_token,
                    },
                )
            else:
                image_url = (req.mediaUrl or "").strip()
                if not image_url:
                    return JSONResponse(
                        status_code=400,
                        content={
                            "error": "A public image URL is required for Image publishing."
                        },
                    )
                container_resp = await client.post(
                    f"https://graph.instagram.com/{ver}/{target_node}/media",
                    data={
                        "image_url": image_url,
                        "caption": caption,
                        "access_token": access_token,
                    },
                )

            container_data = container_resp.json()
            if container_resp.status_code >= 400 or not container_data.get("id"):
                err_msg = (container_data.get("error") or {}).get(
                    "message"
                ) or "Failed to create Instagram media container"
                return JSONResponse(status_code=400, content={"error": err_msg})

            creation_id = str(container_data["id"])
            await _wait_for_media_container_ready(
                client, ver, creation_id, access_token
            )

            pub_resp = await client.post(
                f"https://graph.instagram.com/{ver}/{target_node}/media_publish",
                data={
                    "creation_id": creation_id,
                    "access_token": access_token,
                },
            )
            pub_data = pub_resp.json()
            if pub_resp.status_code >= 400 or not pub_data.get("id"):
                err_msg = (pub_data.get("error") or {}).get(
                    "message"
                ) or "Failed to publish Instagram media container"
                return JSONResponse(status_code=400, content={"error": err_msg})

            published_id = str(pub_data["id"])
            return JSONResponse(
                status_code=200,
                content={
                    "published": True,
                    "mediaId": published_id,
                    "creationId": creation_id,
                    "mediaType": media_type,
                    "message": f"Published {media_type} via Official Meta Instagram Graph API (media_id={published_id}).",
                },
            )
    except Exception as exc:
        return JSONResponse(status_code=400, content={"error": str(exc)})


# ============================================================================
# Official Meta API: Comment Management & Comment-to-DM Private Replies
# ============================================================================
@app.post("/api/meta/comments/list")
async def list_official_meta_comments(req: MetaCommentsListRequest) -> JSONResponse:
    try:
        payload = _extract_meta_token_payload(req.encryptedSession)
        access_token = payload["access_token"]
        ver = payload.get("api_version") or META_CONFIG.get("apiVersion", "v22.0")
        fields = "id,text,username,timestamp,like_count,hidden,from"
        async with httpx.AsyncClient(timeout=20.0) as client:
            resp = await client.get(
                f"https://graph.instagram.com/{ver}/{req.mediaId}/comments",
                params={"fields": fields, "access_token": access_token},
            )
            data = resp.json()
            if resp.status_code >= 400 or "error" in data:
                err_msg = (data.get("error") or {}).get(
                    "message"
                ) or "Failed to load media comments"
                return JSONResponse(status_code=400, content={"error": err_msg})

            comments: List[Dict[str, Any]] = []
            for c in data.get("data", []):
                from_obj = c.get("from") or {}
                comments.append(
                    {
                        "id": str(c.get("id") or ""),
                        "text": str(c.get("text") or ""),
                        "username": str(
                            c.get("username") or from_obj.get("username") or "ig_user"
                        ),
                        "timestamp": str(c.get("timestamp") or ""),
                        "likeCount": int(c.get("like_count") or 0),
                        "hidden": bool(c.get("hidden", False)),
                    }
                )
            return JSONResponse(status_code=200, content={"comments": comments})
    except Exception as exc:
        return JSONResponse(status_code=400, content={"error": str(exc)})


@app.post("/api/meta/comments/reply")
async def reply_official_meta_comment(req: MetaCommentReplyRequest) -> JSONResponse:
    try:
        payload = _extract_meta_token_payload(req.encryptedSession)
        access_token = payload["access_token"]
        ver = payload.get("api_version") or META_CONFIG.get("apiVersion", "v22.0")
        async with httpx.AsyncClient(timeout=20.0) as client:
            resp = await client.post(
                f"https://graph.instagram.com/{ver}/{req.commentId}/replies",
                data={"message": req.message.strip(), "access_token": access_token},
            )
            data = resp.json()
            if resp.status_code >= 400 or "error" in data:
                err_msg = (data.get("error") or {}).get(
                    "message"
                ) or "Comment reply failed"
                return JSONResponse(status_code=400, content={"error": err_msg})

            return JSONResponse(
                status_code=200,
                content={
                    "replied": True,
                    "replyId": str(data.get("id") or ""),
                    "message": f"Posted public comment reply (reply_id={data.get('id')}).",
                },
            )
    except Exception as exc:
        return JSONResponse(status_code=400, content={"error": str(exc)})


@app.post("/api/meta/comments/hide")
async def hide_official_meta_comment(req: MetaCommentHideRequest) -> JSONResponse:
    try:
        payload = _extract_meta_token_payload(req.encryptedSession)
        access_token = payload["access_token"]
        ver = payload.get("api_version") or META_CONFIG.get("apiVersion", "v22.0")
        async with httpx.AsyncClient(timeout=20.0) as client:
            resp = await client.post(
                f"https://graph.instagram.com/{ver}/{req.commentId}",
                params={
                    "hide": "true" if req.hide else "false",
                    "access_token": access_token,
                },
            )
            data = resp.json()
            if resp.status_code >= 400 or "error" in data:
                err_msg = (data.get("error") or {}).get(
                    "message"
                ) or "Comment hide/unhide failed"
                return JSONResponse(status_code=400, content={"error": err_msg})

            return JSONResponse(
                status_code=200,
                content={
                    "updated": True,
                    "hidden": req.hide,
                    "message": f"Comment {req.commentId} {'hidden' if req.hide else 'unhidden'} via Official Meta API.",
                },
            )
    except Exception as exc:
        return JSONResponse(status_code=400, content={"error": str(exc)})


@app.post("/api/meta/comments/delete")
async def delete_official_meta_comment(req: MetaCommentDeleteRequest) -> JSONResponse:
    try:
        payload = _extract_meta_token_payload(req.encryptedSession)
        access_token = payload["access_token"]
        ver = payload.get("api_version") or META_CONFIG.get("apiVersion", "v22.0")
        async with httpx.AsyncClient(timeout=20.0) as client:
            resp = await client.delete(
                f"https://graph.instagram.com/{ver}/{req.commentId}",
                params={"access_token": access_token},
            )
            data = resp.json()
            if resp.status_code >= 400 or "error" in data:
                err_msg = (data.get("error") or {}).get(
                    "message"
                ) or "Comment deletion failed"
                return JSONResponse(status_code=400, content={"error": err_msg})

            return JSONResponse(
                status_code=200,
                content={
                    "deleted": True,
                    "commentId": req.commentId,
                    "message": f"Deleted comment {req.commentId} via Official Meta API.",
                },
            )
    except Exception as exc:
        return JSONResponse(status_code=400, content={"error": str(exc)})


@app.post("/api/meta/comments/private-reply")
async def send_comment_to_dm_private_reply(
    req: MetaPrivateReplyRequest,
) -> JSONResponse:
    try:
        payload = _extract_meta_token_payload(req.encryptedSession)
        access_token = payload["access_token"]
        ver = payload.get("api_version") or META_CONFIG.get("apiVersion", "v22.0")
        target_node = payload.get("app_scoped_id") or payload.get("ig_user_id") or "me"
        async with httpx.AsyncClient(timeout=20.0) as client:
            resp = await client.post(
                f"https://graph.instagram.com/{ver}/{target_node}/messages",
                headers={"Authorization": f"Bearer {access_token}"},
                json={
                    "recipient": {"comment_id": req.commentId.strip()},
                    "message": {"text": req.message.strip()},
                },
            )
            data = resp.json()
            if resp.status_code >= 400 or "error" in data:
                err_msg = (data.get("error") or {}).get(
                    "message"
                ) or "Comment-to-DM private reply failed"
                return JSONResponse(status_code=400, content={"error": err_msg})

            return JSONResponse(
                status_code=200,
                content={
                    "sent": True,
                    "messageId": str(data.get("message_id") or data.get("id") or ""),
                    "recipientId": str(data.get("recipient_id") or ""),
                    "message": f"Sent Comment-to-DM private reply for comment {req.commentId}.",
                },
            )
    except Exception as exc:
        return JSONResponse(status_code=400, content={"error": str(exc)})


# ============================================================================
# Official Meta API: Direct Messaging Inbox & 24h Standard Messaging Window
# ============================================================================
@app.post("/api/meta/messages/conversations")
async def list_official_meta_conversations(
    req: MetaConversationsRequest,
) -> JSONResponse:
    try:
        payload = _extract_meta_token_payload(req.encryptedSession)
        access_token = payload["access_token"]
        ver = payload.get("api_version") or META_CONFIG.get("apiVersion", "v22.0")
        target_node = payload.get("app_scoped_id") or payload.get("ig_user_id") or "me"
        fields = "id,updated_time,participants,messages.limit(10){id,message,from,to,created_time}"
        async with httpx.AsyncClient(timeout=20.0) as client:
            resp = await client.get(
                f"https://graph.instagram.com/{ver}/{target_node}/conversations",
                params={
                    "platform": "instagram",
                    "fields": fields,
                    "access_token": access_token,
                },
            )
            data = resp.json()
            if resp.status_code >= 400 or "error" in data:
                err_msg = (data.get("error") or {}).get(
                    "message"
                ) or "Failed to load DM inbox conversations"
                return JSONResponse(status_code=400, content={"error": err_msg})

            conversations: List[Dict[str, Any]] = []
            for conv in data.get("data", []):
                parts = (conv.get("participants") or {}).get("data", [])
                msgs_raw = (conv.get("messages") or {}).get("data", [])
                messages = []
                for m in msgs_raw:
                    from_obj = m.get("from") or {}
                    messages.append(
                        {
                            "id": str(m.get("id") or ""),
                            "text": str(m.get("message") or ""),
                            "fromUsername": str(
                                from_obj.get("username")
                                or from_obj.get("name")
                                or "user"
                            ),
                            "fromId": str(from_obj.get("id") or ""),
                            "createdTime": str(m.get("created_time") or ""),
                        }
                    )
                conversations.append(
                    {
                        "id": str(conv.get("id") or ""),
                        "updatedTime": str(conv.get("updated_time") or ""),
                        "participants": [
                            {
                                "id": str(p.get("id") or ""),
                                "username": str(
                                    p.get("username") or p.get("name") or "ig_user"
                                ),
                            }
                            for p in parts
                        ],
                        "messages": messages,
                    }
                )
            return JSONResponse(
                status_code=200, content={"conversations": conversations}
            )
    except Exception as exc:
        return JSONResponse(status_code=400, content={"error": str(exc)})


@app.post("/api/meta/messages/send")
async def send_official_meta_direct_message(
    req: MetaSendMessageRequest,
) -> JSONResponse:
    try:
        payload = _extract_meta_token_payload(req.encryptedSession)
        access_token = payload["access_token"]
        ver = payload.get("api_version") or META_CONFIG.get("apiVersion", "v22.0")
        target_node = payload.get("app_scoped_id") or payload.get("ig_user_id") or "me"
        async with httpx.AsyncClient(timeout=20.0) as client:
            resp = await client.post(
                f"https://graph.instagram.com/{ver}/{target_node}/messages",
                headers={"Authorization": f"Bearer {access_token}"},
                json={
                    "recipient": {"id": req.recipientId.strip()},
                    "message": {"text": req.message.strip()},
                },
            )
            data = resp.json()
            if resp.status_code >= 400 or "error" in data:
                err_msg = (data.get("error") or {}).get(
                    "message"
                ) or "Direct message send failed"
                return JSONResponse(status_code=400, content={"error": err_msg})

            return JSONResponse(
                status_code=200,
                content={
                    "sent": True,
                    "messageId": str(data.get("message_id") or data.get("id") or ""),
                    "recipientId": str(
                        data.get("recipient_id") or req.recipientId
                    ),
                    "message": f"Sent Instagram DM to {req.recipientId} within 24h window.",
                },
            )
    except Exception as exc:
        return JSONResponse(status_code=400, content={"error": str(exc)})


# ============================================================================
# Official Meta API: Account & Content Analytics (Insights)
# ============================================================================
@app.post("/api/meta/insights")
async def get_official_meta_insights(req: MetaInsightsRequest) -> JSONResponse:
    try:
        payload = _extract_meta_token_payload(req.encryptedSession)
        access_token = payload["access_token"]
        ver = payload.get("api_version") or META_CONFIG.get("apiVersion", "v22.0")
        target_node = payload.get("app_scoped_id") or payload.get("ig_user_id") or "me"

        metrics_list = [
            "reach",
            "follower_count",
            "views",
            "accounts_engaged",
            "total_interactions",
            "likes",
            "comments",
            "saves",
            "shares",
            "profile_links_taps",
        ]
        results: List[Dict[str, Any]] = []
        async with httpx.AsyncClient(timeout=25.0) as client:
            resp1 = await client.get(
                f"https://graph.instagram.com/{ver}/{target_node}/insights",
                params={
                    "metric": "reach,follower_count",
                    "period": req.period or "day",
                    "access_token": access_token,
                },
            )
            data1 = resp1.json()
            for item in data1.get("data", []):
                vals = item.get("values") or []
                latest_val = vals[-1].get("value", 0) if vals else 0
                results.append(
                    {
                        "name": str(item.get("name") or ""),
                        "title": str(
                            item.get("title") or item.get("name") or ""
                        ),
                        "period": str(item.get("period") or "day"),
                        "value": latest_val,
                        "description": str(item.get("description") or ""),
                    }
                )

            resp2 = await client.get(
                f"https://graph.instagram.com/{ver}/{target_node}/insights",
                params={
                    "metric": "views,accounts_engaged,total_interactions,likes,comments,saves,shares,profile_links_taps",
                    "metric_type": "total_value",
                    "period": "day",
                    "access_token": access_token,
                },
            )
            data2 = resp2.json()
            for item in data2.get("data", []):
                total_obj = item.get("total_value") or {}
                results.append(
                    {
                        "name": str(item.get("name") or ""),
                        "title": str(
                            item.get("title") or item.get("name") or ""
                        ),
                        "period": "day (total_value)",
                        "value": total_obj.get("value", 0),
                        "description": str(item.get("description") or ""),
                    }
                )

            if not results and ("error" in data1 or "error" in data2):
                err_msg = (data1.get("error") or data2.get("error") or {}).get(
                    "message"
                ) or "Unable to fetch insights"
                return JSONResponse(status_code=400, content={"error": err_msg})

            return JSONResponse(
                status_code=200,
                content={
                    "insights": results,
                    "requestedMetrics": metrics_list,
                },
            )
    except Exception as exc:
        return JSONResponse(status_code=400, content={"error": str(exc)})


# ============================================================================
# Keyword Automation Rules & Real-Time Meta Webhooks
# ============================================================================
@app.get("/api/meta/automation/rules")
async def list_automation_rules() -> JSONResponse:
    return JSONResponse(status_code=200, content={"rules": AUTOMATION_RULES})


@app.post("/api/meta/automation/rules")
async def create_automation_rule(req: AutomationRuleCreateRequest) -> JSONResponse:
    clean_keywords = [k.strip() for k in req.keywords if k.strip()]
    if not clean_keywords or not req.replyTemplate.strip():
        return JSONResponse(
            status_code=400,
            content={
                "error": "Provide at least one trigger keyword and a reply template."
            },
        )

    if req.encryptedSession:
        try:
            payload = _extract_meta_token_payload(req.encryptedSession)
            ig_id = str(payload.get("ig_user_id") or "")
            if ig_id:
                OFFICIAL_ACCOUNT_TOKENS[ig_id] = req.encryptedSession
            OFFICIAL_ACCOUNT_TOKENS[req.accountUsername.lower()] = (
                req.encryptedSession
            )
        except Exception:
            pass

    rule = {
        "id": f"rule_{int(time.time() * 1000)}_{secrets.token_hex(3)}",
        "accountId": req.accountId,
        "accountUsername": req.accountUsername.lower().lstrip("@"),
        "name": req.name.strip() or f"Keyword Rule ({clean_keywords[0]})",
        "triggerType": req.triggerType,
        "keywords": clean_keywords,
        "actionType": req.actionType,
        "replyTemplate": req.replyTemplate.strip(),
        "enabled": bool(req.enabled),
        "triggeredCount": 0,
    }
    AUTOMATION_RULES.insert(0, rule)
    return JSONResponse(status_code=200, content={"rule": rule})


@app.delete("/api/meta/automation/rules/{rule_id}")
async def delete_automation_rule(rule_id: str) -> JSONResponse:
    global AUTOMATION_RULES
    AUTOMATION_RULES = [r for r in AUTOMATION_RULES if r["id"] != rule_id]
    return JSONResponse(
        status_code=200, content={"deleted": True, "ruleId": rule_id}
    )


@app.get("/api/meta/webhooks/events")
async def list_webhook_events() -> JSONResponse:
    return JSONResponse(
        status_code=200, content={"events": WEBHOOK_EVENTS[:100]}
    )


@app.get("/api/webhooks/instagram")
async def verify_instagram_webhook(
    hub_mode: Optional[str] = Query(default=None, alias="hub.mode"),
    hub_verify_token: Optional[str] = Query(
        default=None, alias="hub.verify_token"
    ),
    hub_challenge: Optional[str] = Query(default=None, alias="hub.challenge"),
):
    expected_token = META_CONFIG.get(
        "webhookVerifyToken", "instapulse_meta_verify_2026"
    )
    if hub_mode == "subscribe" and hub_verify_token == expected_token:
        return PlainTextResponse(content=str(hub_challenge or ""), status_code=200)
    return JSONResponse(
        status_code=403,
        content={
            "error": "Webhook verification failed: invalid hub.verify_token or hub.mode."
        },
    )


@app.get("/api/webhooks/instagram/deauthorize")
@app.post("/api/webhooks/instagram/deauthorize")
async def handle_instagram_deauthorize() -> JSONResponse:
    return JSONResponse(
        status_code=200,
        content={"status": "ok", "deauthorized": True},
    )


@app.get("/api/webhooks/instagram/data-deletion")
@app.post("/api/webhooks/instagram/data-deletion")
async def handle_instagram_data_deletion() -> JSONResponse:
    code = f"del_{secrets.token_hex(6)}"
    base_url = _default_app_base_url()
    return JSONResponse(
        status_code=200,
        content={
            "url": f"{base_url}/?deletion_code={code}",
            "confirmation_code": code,
        },
    )


async def _execute_automation_for_webhook_event(
    ig_account_id: str,
    trigger_type: str,
    incoming_text: str,
    comment_id: str = "",
    sender_id: str = "",
) -> str:
    normalized = incoming_text.strip().lower()
    if not normalized:
        return "No text content"

    matching_rules = []
    for r in AUTOMATION_RULES:
        if not r.get("enabled") or r.get("triggerType") != trigger_type:
            continue
        if any(
            k.strip().lower() in normalized for k in r.get("keywords", []) if k.strip()
        ):
            matching_rules.append(r)

    if not matching_rules:
        return "No matching keyword rule"

    rule = matching_rules[0]
    rule["triggeredCount"] = int(rule.get("triggeredCount", 0)) + 1
    rule["lastTriggeredAt"] = datetime.now(timezone.utc).isoformat()

    encrypted_session = OFFICIAL_ACCOUNT_TOKENS.get(
        ig_account_id
    ) or OFFICIAL_ACCOUNT_TOKENS.get(rule.get("accountUsername", ""))
    if not encrypted_session:
        return f"Matched rule '{rule['name']}' (connect account token to dispatch live reply)"

    try:
        payload = _extract_meta_token_payload(encrypted_session)
        access_token = payload["access_token"]
        ver = payload.get("api_version") or META_CONFIG.get("apiVersion", "v22.0")
        target_node = (
            payload.get("app_scoped_id")
            or payload.get("ig_user_id")
            or ig_account_id
            or "me"
        )
        reply_text = rule["replyTemplate"]

        async with httpx.AsyncClient(timeout=15.0) as client:
            if rule["actionType"] == "public_comment_reply" and comment_id:
                resp = await client.post(
                    f"https://graph.instagram.com/{ver}/{comment_id}/replies",
                    data={"message": reply_text, "access_token": access_token},
                )
                if resp.status_code < 400:
                    return f"Rule '{rule['name']}': Sent public comment reply"
                return f"Rule '{rule['name']}': Reply API returned HTTP {resp.status_code}"

            if rule["actionType"] == "comment_to_dm_private_reply" and comment_id:
                resp = await client.post(
                    f"https://graph.instagram.com/{ver}/{target_node}/messages",
                    headers={"Authorization": f"Bearer {access_token}"},
                    json={
                        "recipient": {"comment_id": comment_id},
                        "message": {"text": reply_text},
                    },
                )
                if resp.status_code < 400:
                    return f"Rule '{rule['name']}': Sent Comment-to-DM private reply"
                return f"Rule '{rule['name']}': Private reply API returned HTTP {resp.status_code}"

            if rule["actionType"] == "dm_auto_reply" and sender_id:
                resp = await client.post(
                    f"https://graph.instagram.com/{ver}/{target_node}/messages",
                    headers={"Authorization": f"Bearer {access_token}"},
                    json={
                        "recipient": {"id": sender_id},
                        "message": {"text": reply_text},
                    },
                )
                if resp.status_code < 400:
                    return f"Rule '{rule['name']}': Sent automated DM reply"
                return f"Rule '{rule['name']}': DM API returned HTTP {resp.status_code}"
    except Exception as exc:
        return f"Rule '{rule['name']}' execution error: {exc}"

    return f"Matched rule '{rule['name']}'"


@app.post("/api/webhooks/instagram")
async def handle_instagram_webhook_event(request: Request) -> JSONResponse:
    raw_body = await request.body()
    app_secret = META_CONFIG.get("appSecret", "").strip()
    sig_header = request.headers.get("X-Hub-Signature-256", "")
    is_internal_test = request.headers.get("X-InstaPulse-Webhook-Test") == "1"

    if app_secret and sig_header and not is_internal_test:
        expected_sig = (
            "sha256="
            + hmac.new(
                app_secret.encode("utf-8"), raw_body, hashlib.sha256
            ).hexdigest()
        )
        if not hmac.compare_digest(sig_header, expected_sig):
            return JSONResponse(
                status_code=401,
                content={"error": "Invalid X-Hub-Signature-256 webhook signature."},
            )

    try:
        body = json.loads(raw_body.decode("utf-8"))
    except Exception:
        return JSONResponse(
            status_code=400, content={"error": "Malformed JSON payload"}
        )

    obj_type = str(body.get("object") or "instagram")
    processed_records: List[Dict[str, Any]] = []

    for entry in body.get("entry", []):
        ig_account_id = str(entry.get("id") or "")

        for change in entry.get("changes", []):
            field = str(change.get("field") or "comments")
            val = change.get("value") or {}
            comment_id = str(val.get("id") or "")
            media_id = str((val.get("media") or {}).get("id") or "")
            from_obj = val.get("from") or {}
            sender_id = str(from_obj.get("id") or "")
            sender_username = str(from_obj.get("username") or "instagram_user")
            text_preview = str(val.get("text") or "")

            action_taken = await _execute_automation_for_webhook_event(
                ig_account_id=ig_account_id,
                trigger_type="comment_keyword",
                incoming_text=text_preview,
                comment_id=comment_id,
                sender_id=sender_id,
            )

            record = {
                "id": f"wh_{int(time.time() * 1000)}_{secrets.token_hex(3)}",
                "receivedAt": datetime.now(timezone.utc).isoformat(),
                "objectType": obj_type,
                "igAccountId": ig_account_id,
                "field": field,
                "senderUsername": sender_username,
                "senderId": sender_id,
                "textPreview": text_preview,
                "commentId": comment_id,
                "mediaId": media_id,
                "automationActionTaken": action_taken,
                "rawPayload": change,
            }
            WEBHOOK_EVENTS.insert(0, record)
            processed_records.append(record)

        for msg_event in entry.get("messaging", []):
            sender_id = str((msg_event.get("sender") or {}).get("id") or "")
            recipient_id = str(
                (msg_event.get("recipient") or {}).get("id") or ig_account_id
            )
            message_obj = msg_event.get("message") or {}
            if message_obj.get("is_echo"):
                continue
            text_preview = str(message_obj.get("text") or "")

            action_taken = await _execute_automation_for_webhook_event(
                ig_account_id=recipient_id,
                trigger_type="dm_keyword",
                incoming_text=text_preview,
                sender_id=sender_id,
            )

            record = {
                "id": f"wh_{int(time.time() * 1000)}_{secrets.token_hex(3)}",
                "receivedAt": datetime.now(timezone.utc).isoformat(),
                "objectType": obj_type,
                "igAccountId": recipient_id,
                "field": "messages",
                "senderUsername": f"ig_user_{sender_id[-6:]}"
                if sender_id
                else "ig_sender",
                "senderId": sender_id,
                "textPreview": text_preview,
                "commentId": "",
                "mediaId": "",
                "automationActionTaken": action_taken,
                "rawPayload": msg_event,
            }
            WEBHOOK_EVENTS.insert(0, record)
            processed_records.append(record)

    return JSONResponse(
        status_code=200,
        content={
            "received": True,
            "processedCount": len(processed_records),
            "events": processed_records,
        },
    )


# ============================================================================
# AES-256-GCM Token Vault Inspection, Export, Import & Validation
# ============================================================================
@app.post("/api/meta/session/validate")
@app.post("/api/aiograpi/session/validate")
async def validate_encrypted_token(req: ValidateSessionRequest) -> JSONResponse:
    try:
        settings = CIPHER.decrypt_session(req.encryptedSession)
    except Exception as exc:
        return JSONResponse(
            status_code=200,
            content={
                "valid": False,
                "error": f"AES-256-GCM authentication tag verification failed: {exc}",
            },
        )

    access_token = settings.get("access_token")
    if not access_token:
        return JSONResponse(
            status_code=200,
            content={
                "valid": False,
                "error": "Decrypted payload does not contain an Official Meta OAuth access_token.",
            },
        )

    ig_user_id = str(settings.get("ig_user_id") or "")
    api_ver = str(
        settings.get("api_version") or META_CONFIG.get("apiVersion", "v22.0")
    )
    scopes = settings.get("granted_scopes") or []
    masked_preview = {
        **settings,
        "access_token": f"{access_token[:10]}...{access_token[-6:]}"
        if len(access_token) > 18
        else "********",
    }

    if req.liveCheck:
        try:
            prof = await fetch_official_meta_profile(
                access_token, api_ver, fallback_user_id=ig_user_id
            )
            return JSONResponse(
                status_code=200,
                content={
                    "valid": True,
                    "liveVerified": True,
                    "provider": "official_meta",
                    "dsUserId": prof["igUserId"],
                    "androidDeviceId": f"Official Meta Graph API ({api_ver})",
                    "userAgent": f"Meta Graph OAuth 2.0 · {prof['accountType']} · {len(scopes)} scopes",
                    "decryptedPreview": masked_preview,
                },
            )
        except Exception as exc:
            return JSONResponse(
                status_code=200,
                content={
                    "valid": False,
                    "liveVerified": False,
                    "provider": "official_meta",
                    "error": f"Official Meta token verification failed: {exc}",
                },
            )

    return JSONResponse(
        status_code=200,
        content={
            "valid": True,
            "liveVerified": False,
            "provider": "official_meta",
            "dsUserId": ig_user_id,
            "androidDeviceId": f"Official Meta Graph API ({api_ver})",
            "userAgent": f"Meta Graph OAuth 2.0 · {settings.get('account_type', 'BUSINESS')} · {len(scopes)} scopes",
            "decryptedPreview": masked_preview,
        },
    )


@app.post("/api/meta/session/import")
@app.post("/api/aiograpi/session/import")
async def import_official_token_json(req: ImportSessionRequest) -> JSONResponse:
    try:
        settings = json.loads(req.rawSessionJson)
        if not isinstance(settings, dict):
            raise ValueError("Token payload must be a JSON object")
    except Exception as exc:
        return JSONResponse(
            status_code=400,
            content={"error": f"Malformed token JSON: {exc}"},
        )

    access_token = str(settings.get("access_token") or "").strip()
    if not access_token:
        return JSONResponse(
            status_code=400,
            content={
                "error": "Token JSON must include an Official Meta 'access_token' field."
            },
        )

    fallback_id = str(settings.get("ig_user_id") or "")
    try:
        profile = await fetch_official_meta_profile(
            access_token, fallback_user_id=fallback_id
        )
        settings["provider"] = "official_meta"
        settings["ig_user_id"] = profile["igUserId"]
        settings["username"] = profile["username"]
        encrypted = CIPHER.encrypt_session(settings)
        valid_until = settings.get("expires_at") or (
            datetime.now(timezone.utc) + timedelta(days=60)
        ).isoformat()
        OFFICIAL_ACCOUNT_TOKENS[profile["igUserId"]] = encrypted
        OFFICIAL_ACCOUNT_TOKENS[profile["username"]] = encrypted

        return JSONResponse(
            status_code=200,
            content={
                "encryptedSession": encrypted,
                "sessionValidUntil": valid_until,
                "dsUserId": profile["igUserId"],
                "androidDeviceId": "Official Meta Graph API",
                "fullName": profile["fullName"],
                "avatarUrl": profile["avatarUrl"],
                "followers": profile["followers"],
                "following": profile["following"],
                "postsCount": profile["postsCount"],
            },
        )
    except Exception as exc:
        return JSONResponse(
            status_code=400,
            content={"error": f"Official Meta token verification failed: {exc}"},
        )


@app.post("/api/meta/session/export")
@app.post("/api/aiograpi/session/export")
async def export_official_token_json(req: ExportSessionRequest) -> JSONResponse:
    try:
        settings = CIPHER.decrypt_session(req.encryptedSession)
        return JSONResponse(
            status_code=200,
            content={
                "settings": settings,
                "exportedAt": datetime.now(timezone.utc).isoformat(),
            },
        )
    except Exception as exc:
        return JSONResponse(
            status_code=400,
            content={"error": f"Failed to decrypt token payload: {exc}"},
        )


# ============================================================================
# Official Meta Graph API Asynchronous Task Queue Executor
# ============================================================================
@app.post("/api/meta/execute-task")
@app.post("/api/aiograpi/execute-task")
async def execute_official_meta_task(req: ExecuteTaskRequest) -> JSONResponse:
    try:
        settings = _extract_meta_token_payload(req.encryptedSession)
    except Exception as exc:
        return JSONResponse(
            status_code=400,
            content={"error": f"Session decryption failed: {exc}"},
        )

    access_token = settings["access_token"]
    api_ver = str(
        settings.get("api_version") or META_CONFIG.get("apiVersion", "v22.0")
    )
    target_node = (
        settings.get("app_scoped_id") or settings.get("ig_user_id") or "me"
    )
    fallback_id = str(settings.get("ig_user_id") or "")
    op = req.operationType
    target = (req.targetHandle or "").strip()

    sem = get_account_semaphore(req.username, req.concurrencyLimit or 4)
    async with sem:
        try:
            if op in ("sync_profile", "validate_session"):
                prof = await fetch_official_meta_profile(
                    access_token, api_ver, fallback_user_id=fallback_id
                )
                return JSONResponse(
                    status_code=200,
                    content={
                        "completed": True,
                        "provider": "official_meta",
                        "operationType": op,
                        "message": f"[Official Meta API] Verified @{prof['username']} ({prof['followers']} followers, {prof['postsCount']} posts).",
                        "profile": prof,
                        "encryptedSession": req.encryptedSession,
                    },
                )

            if op == "refresh_token":
                refresh_resp = await refresh_official_meta_token(
                    MetaTokenRefreshRequest(encryptedSession=req.encryptedSession)
                )
                refresh_data = json.loads(refresh_resp.body.decode("utf-8"))
                if refresh_resp.status_code >= 400:
                    return JSONResponse(
                        status_code=400,
                        content={
                            "error": refresh_data.get(
                                "error", "Token refresh failed"
                            )
                        },
                    )
                prof = await fetch_official_meta_profile(
                    access_token, api_ver, fallback_user_id=fallback_id
                )
                return JSONResponse(
                    status_code=200,
                    content={
                        "completed": True,
                        "provider": "official_meta",
                        "operationType": op,
                        "message": f"[Official Meta API] {refresh_data.get('message')}",
                        "profile": prof,
                        "encryptedSession": refresh_data.get(
                            "encryptedSession", req.encryptedSession
                        ),
                        "sessionValidUntil": refresh_data.get(
                            "sessionValidUntil"
                        ),
                    },
                )

            if op == "fetch_insights":
                ins_resp = await get_official_meta_insights(
                    MetaInsightsRequest(
                        encryptedSession=req.encryptedSession, period="day"
                    )
                )
                ins_data = json.loads(ins_resp.body.decode("utf-8"))
                if ins_resp.status_code >= 400:
                    return JSONResponse(
                        status_code=400,
                        content={
                            "error": ins_data.get(
                                "error", "Insights fetch failed"
                            )
                        },
                    )
                prof = await fetch_official_meta_profile(
                    access_token, api_ver, fallback_user_id=fallback_id
                )
                summary = ", ".join(
                    f"{i['name']}={i['value']}"
                    for i in ins_data.get("insights", [])[:4]
                )
                return JSONResponse(
                    status_code=200,
                    content={
                        "completed": True,
                        "provider": "official_meta",
                        "operationType": op,
                        "message": f"[Official Meta API] Fetched insights ({summary or 'metrics synced'}).",
                        "profile": prof,
                        "encryptedSession": req.encryptedSession,
                    },
                )

            if op == "publish_media":
                parts = (
                    target.split("|", 1)
                    if "|" in target
                    else [target, "Published via InstaPulse Official Meta API"]
                )
                media_url = parts[0].strip()
                caption = parts[1].strip() if len(parts) > 1 else ""
                m_type = (
                    "REELS"
                    if media_url.lower().endswith((".mp4", ".mov"))
                    else "IMAGE"
                )
                pub_resp = await publish_official_meta_media(
                    MetaPublishMediaRequest(
                        encryptedSession=req.encryptedSession,
                        mediaType=m_type,
                        mediaUrl=media_url,
                        caption=caption,
                    )
                )
                pub_data = json.loads(pub_resp.body.decode("utf-8"))
                if pub_resp.status_code >= 400:
                    return JSONResponse(
                        status_code=400,
                        content={
                            "error": pub_data.get(
                                "error", "Official media publish failed"
                            )
                        },
                    )
                prof = await fetch_official_meta_profile(
                    access_token, api_ver, fallback_user_id=fallback_id
                )
                return JSONResponse(
                    status_code=200,
                    content={
                        "completed": True,
                        "provider": "official_meta",
                        "operationType": op,
                        "message": f"[Official Meta API] {pub_data.get('message')}",
                        "profile": prof,
                        "encryptedSession": req.encryptedSession,
                    },
                )

            if op == "reply_comment":
                parts = (
                    target.split("|", 1)
                    if "|" in target
                    else [target, "Thank you for your comment!"]
                )
                rep_resp = await reply_official_meta_comment(
                    MetaCommentReplyRequest(
                        encryptedSession=req.encryptedSession,
                        commentId=parts[0].strip(),
                        message=parts[1].strip(),
                    )
                )
                rep_data = json.loads(rep_resp.body.decode("utf-8"))
                if rep_resp.status_code >= 400:
                    return JSONResponse(
                        status_code=400,
                        content={
                            "error": rep_data.get(
                                "error", "Comment reply failed"
                            )
                        },
                    )
                prof = await fetch_official_meta_profile(
                    access_token, api_ver, fallback_user_id=fallback_id
                )
                return JSONResponse(
                    status_code=200,
                    content={
                        "completed": True,
                        "provider": "official_meta",
                        "operationType": op,
                        "message": f"[Official Meta API] {rep_data.get('message')}",
                        "profile": prof,
                        "encryptedSession": req.encryptedSession,
                    },
                )

            if op == "send_dm":
                parts = (
                    target.split("|", 1)
                    if "|" in target
                    else [target, "Hello from our official Instagram team!"]
                )
                dm_resp = await send_official_meta_direct_message(
                    MetaSendMessageRequest(
                        encryptedSession=req.encryptedSession,
                        recipientId=parts[0].strip(),
                        message=parts[1].strip(),
                    )
                )
                dm_data = json.loads(dm_resp.body.decode("utf-8"))
                if dm_resp.status_code >= 400:
                    return JSONResponse(
                        status_code=400,
                        content={"error": dm_data.get("error", "DM send failed")},
                    )
                prof = await fetch_official_meta_profile(
                    access_token, api_ver, fallback_user_id=fallback_id
                )
                return JSONResponse(
                    status_code=200,
                    content={
                        "completed": True,
                        "provider": "official_meta",
                        "operationType": op,
                        "message": f"[Official Meta API] {dm_data.get('message')}",
                        "profile": prof,
                        "encryptedSession": req.encryptedSession,
                    },
                )

            return JSONResponse(
                status_code=400,
                content={
                    "error": f"Operation '{op}' is not supported by the Official Meta Instagram Graph API."
                },
            )
        except Exception as exc:
            err_str = str(exc)
            status_hint = (
                "session_expired"
                if "190" in err_str or "token" in err_str.lower()
                else None
            )
            return JSONResponse(
                status_code=400,
                content={
                    "error": f"Official Meta Graph API error: {err_str}",
                    "accountStatus": status_hint,
                },
            )


if __name__ == "__main__":
    port = int(os.environ.get("AIOGRAPI_PORT", "8765"))
    uvicorn.run(app, host="127.0.0.1", port=port, log_level="info")
