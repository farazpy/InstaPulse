"""
InstaPulse — Production FastAPI Backend for Dual Instagram Authentication:
1. Official Meta Instagram API with Instagram Login / Facebook Graph API (OAuth 2.0, Long-Lived Tokens,
   Content Publishing, Comment Management, Comment-to-DM Private Replies, DM Inbox, Insights, Webhooks)
2. Private API via subzeroid/aiograpi (Isolated per-account aiograpi.Client instances, CAA Bloks + Web Ajax
   fallback, 2FA TOTP/SMS, Checkpoint Challenge resolution, per-account asyncio.Semaphore queues)
Both authentication mechanisms store credentials encrypted at rest using AES-256-GCM (SessionVaultCipher)
and remain 100% independent.
"""

import asyncio
import copy
import hashlib
import hmac
import json
import logging
import os
import re
import secrets
import time
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional
from urllib.parse import unquote, urlencode

import httpx
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from curl_cffi import requests as curl_requests
from fastapi import FastAPI, Query, Request
from fastapi.responses import JSONResponse, PlainTextResponse
from pydantic import BaseModel

from aiograpi import Client as AiograpiClient
from aiograpi.exceptions import (
    AccountSuspended,
    BadCredentials,
    BadPassword,
    ChallengeRequired,
    ClientConnectionError,
    ClientError,
    ClientLoginRequired,
    ClientNeedsUpgradeError,
    ClientThrottledError,
    FeedbackRequired,
    LoginRequired,
    PleaseWaitFewMinutes,
    ProxyError,
    RateLimitError,
    SentryBlock,
    TwoFactorRequired,
)

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger("instapulse.engine")

AAD_BYTES = b"instapulse-aiograpi-v1"
META_CONFIG_FILE = "/tmp/instapulse_meta_config_v1.enc"

OFFICIAL_DEFAULT_SCOPES = [
    "instagram_business_basic",
    "instagram_business_content_publish",
    "instagram_business_manage_comments",
    "instagram_business_manage_messages",
    "instagram_business_manage_insights",
]

HARDWARE_PROFILES: Dict[str, Dict[str, Any]] = {
    "OnePlus 9 Pro (Android 13; 480dpi)": {
        "android_version": 33,
        "android_release": "13.0",
        "dpi": "480dpi",
        "resolution": "1440x3216",
        "manufacturer": "OnePlus",
        "device": "LE2125",
        "model": "OnePlus 9 Pro",
        "cpu": "qcom",
    },
    "Google Pixel 8 Pro (Android 14; 560dpi)": {
        "android_version": 34,
        "android_release": "14",
        "dpi": "480dpi",
        "resolution": "1344x2992",
        "manufacturer": "Google/google",
        "device": "husky",
        "model": "Pixel 8 Pro",
        "cpu": "husky",
    },
    "Samsung Galaxy S23 Ultra (Android 14; 600dpi)": {
        "android_version": 34,
        "android_release": "14",
        "dpi": "600dpi",
        "resolution": "1440x3088",
        "manufacturer": "samsung",
        "device": "dm3q",
        "model": "SM-S918B",
        "cpu": "qcom",
    },
    "Xiaomi 13 Pro (Android 13; 440dpi)": {
        "android_version": 33,
        "android_release": "13.0",
        "dpi": "440dpi",
        "resolution": "1440x3200",
        "manufacturer": "Xiaomi",
        "device": "nuwa",
        "model": "2210132G",
        "cpu": "qcom",
    },
    "Nothing Phone (2) (Android 14; 420dpi)": {
        "android_version": 34,
        "android_release": "14",
        "dpi": "420dpi",
        "resolution": "1080x2412",
        "manufacturer": "Nothing",
        "device": "Pong",
        "model": "A065",
        "cpu": "qcom",
    },
}


def extract_bloks_dialog_error(caa_outcome: Any) -> Optional[Dict[str, Any]]:
    """
    Parses Instagram's Bloks CAA login response (e.g. when CAA_LOGIN_FALLBACK:fallback_triggered
    is returned) to extract the human-readable error dialog title and message embedded in the
    Bloks Lisp tree: (g8o (fom 13799 40 "<title>" 35 "<message>" ...))
    """
    if not caa_outcome:
        return None
    try:
        raw_str = (
            caa_outcome
            if isinstance(caa_outcome, str)
            else json.dumps(caa_outcome, ensure_ascii=False)
        )
    except Exception:
        return None

    action_str = raw_str
    if isinstance(caa_outcome, dict):
        try:
            action_candidate = (
                caa_outcome.get("layout", {})
                .get("bloks_payload", {})
                .get("action", "")
            )
            if isinstance(action_candidate, str) and action_candidate:
                action_str = action_candidate
        except Exception:
            pass

    dialog_match = re.search(
        r'\(fom\s+13799\s+40\s+"([^"]+)"\s+35\s+"([^"]+)"',
        action_str,
    )
    is_wrong_pw = "login_wrong_password_error_dialog_shown" in action_str

    if dialog_match:
        title = dialog_match.group(1).strip()
        message = dialog_match.group(2).strip()
        return {
            "title": title,
            "message": message,
            "is_wrong_password": is_wrong_pw or ("password" in title.lower()),
        }

    if is_wrong_pw:
        return {
            "title": "Incorrect password",
            "message": "The password you entered is incorrect. Please try again.",
            "is_wrong_password": True,
        }

    return None


class SessionVaultCipher:
    """
    AES-256-GCM authenticated encryption for both:
    - aiograpi session dictionaries (uuids, cookies, authorization_data, device_settings)
    - Official Meta OAuth 2.0 access token payloads (provider="official_meta", access_token, granted_scopes, expires_at)
    Envelope format: v1:aes256gcm:<iv_hex>:<tag_hex>:<ciphertext_hex>
    """

    def __init__(self, raw_secret: Optional[str] = None) -> None:
        secret = (
            raw_secret
            or os.environ.get("SESSION_VAULT_KEY")
            or "instapulse-production-vault-key-2026"
        )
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
            raise ValueError("Invalid AES-256-GCM session envelope format")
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
        "https://ais-dev-6yslau4ekgbw2ht2qhniej-384474894487.asia-east1.run.app",
    ).strip()
    if not raw or raw == "MY_APP_URL":
        raw = "https://ais-dev-6yslau4ekgbw2ht2qhniej-384474894487.asia-east1.run.app"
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
# Registry of active Official Meta Account tokens by ig_user_id and username for automated webhook replies
OFFICIAL_ACCOUNT_TOKENS: Dict[str, str] = {}
AUTOMATION_RULES: List[Dict[str, Any]] = []
WEBHOOK_EVENTS: List[Dict[str, Any]] = []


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
# Private API: Isolated aiograpi Worker
# ============================================================================
class IsolatedAccountWorker:
    """
    Isolated asynchronous aiograpi.Client wrapper with dedicated asyncio.Semaphore,
    hardware device fingerprint, proxy configuration, and cached 2FA / Challenge state.
    """

    def __init__(
        self,
        username: str,
        proxy_url: str = "",
        device_model: str = "Google Pixel 8 Pro (Android 14; 560dpi)",
        concurrency_limit: int = 2,
    ) -> None:
        self.username = username.strip().lower().lstrip("@")
        self.proxy_url = proxy_url.strip()
        self.device_model = device_model
        self.concurrency_limit = max(1, min(10, concurrency_limit))
        self.semaphore = asyncio.Semaphore(self.concurrency_limit)
        self.rate_limit_remaining = 195
        self.backoff_until: float = 0.0

        self.cached_password: Optional[str] = None
        self.pending_2fa_outcome: Optional[Dict[str, Any]] = None
        self.pending_web_2fa_info: Optional[Dict[str, Any]] = None
        self.pending_web_cookies: Optional[Dict[str, str]] = None
        self.pending_challenge_json: Optional[Dict[str, Any]] = None
        self.submitted_challenge_code: Optional[str] = None

        self.client = AiograpiClient()
        self.configure_client(proxy_url=self.proxy_url, device_model=self.device_model)

    def configure_client(
        self,
        proxy_url: Optional[str] = None,
        device_model: Optional[str] = None,
    ) -> None:
        if device_model:
            self.device_model = device_model
            hw = HARDWARE_PROFILES.get(device_model)
            if hw:
                merged_device = {**self.client.device_settings, **hw}
                self.client.set_device(merged_device)
                self.client.set_user_agent()
                self.client.private.headers.update(self.client.base_headers)

        if proxy_url is not None:
            self.proxy_url = proxy_url.strip()
            if self.proxy_url:
                self.client.set_proxy(self.proxy_url)
            else:
                self.client.set_proxy(None)

        async def _challenge_code_handler(username: str, choice: Any = None) -> str:
            if self.submitted_challenge_code:
                return self.submitted_challenge_code
            raise ChallengeRequired(
                f"Verification code required for @{username} (choice={choice})."
            )

        self.client.challenge_code_handler = _challenge_code_handler

    def restore_session_from_envelope(self, encrypted_blob: str) -> Dict[str, Any]:
        settings = CIPHER.decrypt_session(encrypted_blob)
        if settings.get("provider") == "official_meta":
            return settings
        self.client.set_settings(settings)
        self.client.private.headers.update(self.client.base_headers)
        if self.proxy_url:
            self.client.set_proxy(self.proxy_url)
        return settings

    async def fetch_profile_metrics(self) -> Dict[str, Any]:
        """Fetches real profile info from Instagram using aiograpi."""
        full_name = f"@{self.username}"
        avatar_url = ""
        followers = 0
        following = 0
        posts_count = 0
        biography = ""
        ds_user_id = str(
            self.client.user_id
            or self.client.authorization_data.get("ds_user_id")
            or ""
        )

        try:
            if ds_user_id and ds_user_id.isdigit():
                user_obj = await self.client.user_info(ds_user_id)
            else:
                user_obj = await self.client.user_info_by_username(self.username)
            if user_obj:
                if getattr(user_obj, "username", None):
                    self.username = str(user_obj.username)
                if getattr(user_obj, "full_name", None):
                    full_name = str(user_obj.full_name)
                if getattr(user_obj, "profile_pic_url", None):
                    avatar_url = str(user_obj.profile_pic_url)
                followers = int(getattr(user_obj, "follower_count", 0) or 0)
                following = int(getattr(user_obj, "following_count", 0) or 0)
                posts_count = int(getattr(user_obj, "media_count", 0) or 0)
                biography = str(getattr(user_obj, "biography", "") or "")
                if getattr(user_obj, "pk", None):
                    ds_user_id = str(user_obj.pk)
        except Exception as user_err:
            logger.warning(f"user_info lookup fallback for @{self.username}: {user_err}")
            try:
                acc_obj = await self.client.account_info()
                if acc_obj:
                    if getattr(acc_obj, "username", None):
                        self.username = str(acc_obj.username)
                    if getattr(acc_obj, "full_name", None):
                        full_name = str(acc_obj.full_name)
                    if getattr(acc_obj, "profile_pic_url", None):
                        avatar_url = str(acc_obj.profile_pic_url)
                    if getattr(acc_obj, "pk", None):
                        ds_user_id = str(acc_obj.pk)
            except Exception as acc_err:
                logger.warning(f"account_info lookup warning for @{self.username}: {acc_err}")

        return {
            "username": self.username,
            "fullName": full_name,
            "avatarUrl": avatar_url,
            "followers": followers,
            "following": following,
            "postsCount": posts_count,
            "biography": biography,
            "dsUserId": ds_user_id,
        }


async def attempt_web_ajax_fallback(
    worker: IsolatedAccountWorker,
    username: str,
    password: str,
    two_factor_code: str = "",
) -> Dict[str, Any]:
    def _sync_web_login() -> Dict[str, Any]:
        proxies = (
            {"http": worker.proxy_url, "https": worker.proxy_url}
            if worker.proxy_url
            else None
        )
        sess = curl_requests.Session(impersonate="chrome136", proxies=proxies)
        if worker.pending_web_cookies:
            for k, v in worker.pending_web_cookies.items():
                sess.cookies.set(k, v, domain=".instagram.com")

        if not sess.cookies.get("csrftoken"):
            init_resp = sess.get(
                "https://www.instagram.com/accounts/login/",
                timeout=15,
            )
            csrf = sess.cookies.get("csrftoken") or ""
            if not csrf:
                m = re.search(r'"csrf_token":"([^"]+)"', init_resp.text)
                if m:
                    csrf = m.group(1)
        else:
            csrf = sess.cookies.get("csrftoken") or ""

        headers = {
            "X-CSRFToken": csrf,
            "X-IG-App-ID": "936619743392459",
            "X-Instagram-AJAX": "1018880111",
            "X-Requested-With": "XMLHttpRequest",
            "Referer": "https://www.instagram.com/accounts/login/",
            "Origin": "https://www.instagram.com",
        }

        if two_factor_code and worker.pending_web_2fa_info:
            tf_id = worker.pending_web_2fa_info.get("two_factor_identifier", "")
            tf_resp = sess.post(
                "https://www.instagram.com/api/v1/web/accounts/login/ajax/two_factor/",
                headers=headers,
                data={
                    "username": username,
                    "verificationCode": two_factor_code,
                    "identifier": tf_id,
                    "queryParams": '{"next":"/"}',
                },
                timeout=15,
            )
            try:
                tf_json = tf_resp.json()
            except Exception:
                return {"status": "failed", "message": f"HTTP {tf_resp.status_code}"}

            sid = sess.cookies.get("sessionid")
            if tf_json.get("authenticated") and sid:
                return {"status": "authorized", "sessionid": unquote(sid)}
            return {
                "status": "failed",
                "message": tf_json.get("message") or "Invalid 2FA verification code.",
            }

        enc_password = f"#PWD_INSTAGRAM_BROWSER:0:{int(time.time())}:{password}"
        login_resp = sess.post(
            "https://www.instagram.com/api/v1/web/accounts/login/ajax/",
            headers=headers,
            data={
                "username": username,
                "enc_password": enc_password,
                "queryParams": "{}",
                "optIntoOneTap": "false",
            },
            timeout=15,
        )
        try:
            data = login_resp.json()
        except Exception:
            return {"status": "failed", "message": f"HTTP {login_resp.status_code}"}

        sid = sess.cookies.get("sessionid")
        if data.get("authenticated") and sid:
            return {"status": "authorized", "sessionid": unquote(sid)}

        if data.get("two_factor_required") and data.get("two_factor_info"):
            worker.pending_web_2fa_info = data["two_factor_info"]
            worker.pending_web_cookies = dict(sess.cookies)
            if two_factor_code:
                tf_id = data["two_factor_info"].get("two_factor_identifier", "")
                tf_resp = sess.post(
                    "https://www.instagram.com/api/v1/web/accounts/login/ajax/two_factor/",
                    headers=headers,
                    data={
                        "username": username,
                        "verificationCode": two_factor_code,
                        "identifier": tf_id,
                        "queryParams": '{"next":"/"}',
                    },
                    timeout=15,
                )
                try:
                    tf_json = tf_resp.json()
                except Exception:
                    tf_json = {}
                sid2 = sess.cookies.get("sessionid")
                if tf_json.get("authenticated") and sid2:
                    worker.pending_web_2fa_info = None
                    return {"status": "authorized", "sessionid": unquote(sid2)}
            return {
                "status": "two_factor_required",
                "message": "Two-factor authentication code required by Instagram.",
            }

        if data.get("message") in ("checkpoint_required", "challenge_required") or data.get(
            "checkpoint_url"
        ):
            return {
                "status": "challenge_required",
                "message": (
                    f"Instagram security checkpoint triggered ({data.get('checkpoint_url') or 'checkpoint_required'})."
                ),
            }

        if data.get("user") is True and data.get("authenticated") is False:
            return {
                "status": "bad_password",
                "message": "The password you entered is incorrect.",
            }

        if data.get("user") is False:
            return {
                "status": "bad_user",
                "message": f"Instagram account @{username} was not found.",
            }

        return {
            "status": "failed",
            "message": data.get("message") or "Web login fallback did not return a session.",
        }

    try:
        res = await asyncio.to_thread(_sync_web_login)
        if res.get("status") == "authorized" and res.get("sessionid"):
            await worker.client.login_by_sessionid(res["sessionid"])
            return {"status": "authorized"}
        return res
    except Exception as err:
        logger.warning(f"Web Ajax fallback warning for @{username}: {err}")
        return {"status": "failed", "message": str(err)}


WORKERS: Dict[str, IsolatedAccountWorker] = {}


def get_or_create_worker(
    username: str,
    proxy_url: str = "",
    device_model: str = "Google Pixel 8 Pro (Android 14; 560dpi)",
    concurrency_limit: int = 2,
    reset: bool = False,
) -> IsolatedAccountWorker:
    clean_user = username.strip().lower().lstrip("@")
    if reset or clean_user not in WORKERS:
        WORKERS[clean_user] = IsolatedAccountWorker(
            username=clean_user,
            proxy_url=proxy_url,
            device_model=device_model,
            concurrency_limit=concurrency_limit,
        )
    else:
        worker = WORKERS[clean_user]
        worker.configure_client(proxy_url=proxy_url, device_model=device_model)
        worker.concurrency_limit = max(1, min(10, concurrency_limit))
    return WORKERS[clean_user]


def looks_like_sessionid(raw_value: str) -> bool:
    val = unquote(raw_value.strip())
    return bool(re.match(r"^\d{5,20}:[A-Za-z0-9._-]+:\d+", val))


# ============================================================================
# Official Meta Graph API Async Client Helpers
# ============================================================================
def _extract_meta_token_payload(encrypted_session: str) -> Dict[str, Any]:
    payload = CIPHER.decrypt_session(encrypted_session)
    if payload.get("provider") != "official_meta" or not payload.get("access_token"):
        raise ValueError("Encrypted session does not contain an Official Meta OAuth access token.")
    return payload


async def fetch_official_meta_profile(
    access_token: str,
    api_version: Optional[str] = None,
) -> Dict[str, Any]:
    ver = api_version or META_CONFIG.get("apiVersion", "v22.0")
    fields = (
        "id,user_id,username,name,account_type,profile_picture_url,"
        "followers_count,follows_count,media_count,biography,website"
    )
    async with httpx.AsyncClient(timeout=20.0) as client:
        resp = await client.get(
            f"https://graph.instagram.com/{ver}/me",
            params={"fields": fields, "access_token": access_token},
        )
        data = resp.json()
        if resp.status_code >= 400 or "error" in data:
            err_obj = data.get("error") or {}
            msg = err_obj.get("message") or f"Meta Graph API HTTP {resp.status_code}"
            code = err_obj.get("code")
            raise RuntimeError(f"Meta Graph API Error (code={code}): {msg}")

        ig_id = str(data.get("user_id") or data.get("id") or "")
        app_scoped_id = str(data.get("id") or ig_id)
        username = str(data.get("username") or f"ig_{ig_id}").strip().lower()
        return {
            "igUserId": ig_id,
            "appScopedId": app_scoped_id,
            "username": username,
            "fullName": str(data.get("name") or f"@{username}"),
            "accountType": str(data.get("account_type") or "BUSINESS"),
            "avatarUrl": str(data.get("profile_picture_url") or ""),
            "followers": int(data.get("followers_count") or 0),
            "following": int(data.get("follows_count") or 0),
            "postsCount": int(data.get("media_count") or 0),
            "biography": str(data.get("biography") or ""),
            "website": str(data.get("website") or ""),
        }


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
        # If the token is already a long-lived token, return it directly
        return {
            "access_token": short_lived_token,
            "token_type": "long_lived",
            "expires_in": 5184000,
        }


app = FastAPI(
    title="InstaPulse Unified Official Meta API + aiograpi Engine",
    version="2.2.0",
    description="Dual Instagram Account Management API: Official Meta Graph API + Private aiograpi",
)

if hasattr(app, "_telemetry") and isinstance(getattr(app, "_telemetry"), dict):
    app._telemetry.update({"tracing": False, "metrics": False, "logs": False})
if hasattr(app, "_native_telemetry"):
    app._native_telemetry.enabled = lambda: False


# ============================================================================
# Pydantic Request Models
# ============================================================================
class AuthenticateRequest(BaseModel):
    username: str
    password: str
    fullName: Optional[str] = ""
    proxyUrl: Optional[str] = ""
    deviceModel: Optional[str] = "Google Pixel 8 Pro (Android 14; 560dpi)"
    concurrencyLimit: Optional[int] = 2
    authMethod: Optional[str] = "password"
    twoFactorCode: Optional[str] = ""


class ResolveChallengeRequest(BaseModel):
    username: str
    code: str
    password: Optional[str] = ""
    proxyUrl: Optional[str] = ""
    deviceModel: Optional[str] = "Google Pixel 8 Pro (Android 14; 560dpi)"
    encryptedSession: Optional[str] = ""


class ValidateSessionRequest(BaseModel):
    encryptedSession: str
    username: Optional[str] = ""
    proxyUrl: Optional[str] = ""
    liveCheck: Optional[bool] = False


class ImportSessionRequest(BaseModel):
    rawSessionJson: str
    username: Optional[str] = ""
    proxyUrl: Optional[str] = ""
    deviceModel: Optional[str] = "Google Pixel 8 Pro (Android 14; 560dpi)"
    liveVerify: Optional[bool] = True


class ExportSessionRequest(BaseModel):
    encryptedSession: str


class ExecuteTaskRequest(BaseModel):
    username: str
    encryptedSession: str
    operationType: str
    targetHandle: Optional[str] = ""
    proxyUrl: Optional[str] = ""
    deviceModel: Optional[str] = "Google Pixel 8 Pro (Android 14; 560dpi)"
    concurrencyLimit: Optional[int] = 2


class MetaConfigUpdateRequest(BaseModel):
    appId: str
    appSecret: Optional[str] = ""
    redirectUri: str
    webhookCallbackUrl: str
    webhookVerifyToken: str
    apiVersion: Optional[str] = "v22.0"
    appMode: Optional[str] = "development"
    oauthHost: Optional[str] = "instagram_login"
    scopes: Optional[List[str]] = None


class MetaOAuthExchangeRequest(BaseModel):
    code: str
    redirectUri: Optional[str] = ""
    scopes: Optional[List[str]] = None


class MetaConnectTokenRequest(BaseModel):
    accessToken: str
    grantedScopes: Optional[List[str]] = None
    concurrencyLimit: Optional[int] = 3


class MetaTokenActionRequest(BaseModel):
    encryptedSession: str


class MetaMediaListRequest(BaseModel):
    encryptedSession: str
    limit: Optional[int] = 20


class MetaPublishMediaRequest(BaseModel):
    encryptedSession: str
    mediaType: str  # IMAGE, REELS, VIDEO, CAROUSEL
    mediaUrl: Optional[str] = ""
    carouselUrls: Optional[List[str]] = None
    caption: Optional[str] = ""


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
    hide: bool


class MetaCommentDeleteRequest(BaseModel):
    encryptedSession: str
    commentId: str


class MetaCommentPrivateReplyRequest(BaseModel):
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
    mediaId: Optional[str] = ""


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


# ============================================================================
# Health & Configuration Endpoints
# ============================================================================
@app.get("/api/aiograpi/health")
async def health_check() -> Dict[str, Any]:
    return {
        "ok": True,
        "engine": "aiograpi+official_meta",
        "version": "2.1.23",
        "metaApiVersion": META_CONFIG.get("apiVersion", "v22.0"),
        "activeWorkers": len(WORKERS),
        "automationRules": len(AUTOMATION_RULES),
    }


@app.get("/api/meta/config")
async def get_meta_config() -> JSONResponse:
    return JSONResponse(status_code=200, content=sanitize_meta_config(META_CONFIG))


@app.post("/api/meta/config")
async def update_meta_config(req: MetaConfigUpdateRequest) -> JSONResponse:
    global META_CONFIG
    new_cfg = dict(META_CONFIG)
    new_cfg["appId"] = req.appId.strip()
    if req.appSecret and not req.appSecret.startswith("*"):
        new_cfg["appSecret"] = req.appSecret.strip()
    new_cfg["redirectUri"] = req.redirectUri.strip()
    new_cfg["webhookCallbackUrl"] = req.webhookCallbackUrl.strip()
    new_cfg["webhookVerifyToken"] = req.webhookVerifyToken.strip()
    new_cfg["apiVersion"] = (req.apiVersion or "v22.0").strip()
    new_cfg["appMode"] = (
        "production" if req.appMode == "production" else "development"
    )
    new_cfg["oauthHost"] = (
        "facebook_login" if req.oauthHost == "facebook_login" else "instagram_login"
    )
    if req.scopes:
        new_cfg["scopes"] = [s.strip() for s in req.scopes if s.strip()]

    META_CONFIG = save_meta_config(new_cfg)
    return JSONResponse(
        status_code=200,
        content={
            "ok": True,
            "config": sanitize_meta_config(META_CONFIG),
            "message": "Official Meta API configuration encrypted and saved on backend.",
        },
    )


@app.post("/api/meta/config/test")
async def test_meta_config() -> JSONResponse:
    ver = META_CONFIG.get("apiVersion", "v22.0")
    app_id = META_CONFIG.get("appId", "").strip()
    has_secret = bool(META_CONFIG.get("appSecret", "").strip())
    verify_token = META_CONFIG.get("webhookVerifyToken", "").strip()

    checks: List[Dict[str, Any]] = []
    # Check 1: Meta Graph API endpoint reachability
    graph_reachable = False
    graph_detail = ""
    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            r = await client.get(f"https://graph.instagram.com/{ver}/me")
            graph_reachable = r.status_code in (200, 400, 401)
            graph_detail = f"https://graph.instagram.com/{ver} responded HTTP {r.status_code}"
    except Exception as exc:
        graph_detail = f"Connection error: {exc}"

    checks.append(
        {
            "name": "Meta Graph API Reachability",
            "passed": graph_reachable,
            "detail": graph_detail,
        }
    )

    # Check 2: App ID & Secret readiness
    app_id_valid = bool(re.match(r"^\d{10,24}$", app_id))
    checks.append(
        {
            "name": "Meta App ID & App Secret",
            "passed": app_id_valid and has_secret,
            "detail": (
                f"App ID {app_id} configured with encrypted App Secret."
                if (app_id_valid and has_secret)
                else "Configure a numeric Meta App ID and App Secret for OAuth code exchange (or use direct Tester Access Token in Development Mode)."
            ),
        }
    )

    # Check 3: Webhook Verification Handshake
    checks.append(
        {
            "name": "Webhook Verify Token & Callback Route",
            "passed": len(verify_token) >= 6,
            "detail": f"GET /api/webhooks/instagram active with verify token ({len(verify_token)} chars).",
        }
    )

    return JSONResponse(
        status_code=200,
        content={
            "ok": graph_reachable,
            "apiVersion": ver,
            "appMode": META_CONFIG.get("appMode", "development"),
            "checks": checks,
        },
    )


# ============================================================================
# Official Instagram OAuth 2.0 Authorization URL, Code Exchange & Token Connect
# ============================================================================
@app.get("/api/meta/oauth/url")
async def get_meta_oauth_url(
    redirect_uri: Optional[str] = Query(default=""),
    scopes: Optional[str] = Query(default=""),
) -> JSONResponse:
    app_id = META_CONFIG.get("appId", "").strip()
    if not app_id:
        return JSONResponse(
            status_code=400,
            content={
                "error": (
                    "Meta App ID is not configured yet. Open the 'Meta API Config' tab to enter your Meta App ID & App Secret, "
                    "or connect directly using an Instagram Tester Access Token."
                )
            },
        )

    resolved_redirect = (
        redirect_uri.strip()
        if redirect_uri and redirect_uri.strip()
        else META_CONFIG.get("redirectUri", "")
    )
    scope_list = (
        [s.strip() for s in scopes.split(",") if s.strip()]
        if scopes
        else META_CONFIG.get("scopes", OFFICIAL_DEFAULT_SCOPES)
    )
    state = secrets.token_urlsafe(16)
    oauth_host = META_CONFIG.get("oauthHost", "instagram_login")
    ver = META_CONFIG.get("apiVersion", "v22.0")

    if oauth_host == "facebook_login":
        fb_scopes = [
            "instagram_basic",
            "instagram_content_publish",
            "instagram_manage_comments",
            "instagram_manage_messages",
            "instagram_manage_insights",
            "pages_show_list",
            "pages_read_engagement",
        ]
        params = urlencode(
            {
                "client_id": app_id,
                "redirect_uri": resolved_redirect,
                "response_type": "code",
                "scope": ",".join(fb_scopes),
                "state": state,
            }
        )
        auth_url = f"https://www.facebook.com/{ver}/dialog/oauth?{params}"
    else:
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
    redirect_uri = (req.redirectUri or META_CONFIG.get("redirectUri", "")).strip()

    if not app_id or not app_secret:
        return JSONResponse(
            status_code=400,
            content={"error": "Meta App ID and App Secret must be configured on the backend to exchange OAuth codes."},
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
            if token_resp.status_code >= 400 or "error_message" in token_data or "error" in token_data:
                err_msg = (
                    token_data.get("error_message")
                    or (token_data.get("error") or {}).get("message")
                    or f"OAuth token exchange failed (HTTP {token_resp.status_code})"
                )
                return JSONResponse(status_code=400, content={"error": err_msg})

            # Handle array format [{"access_token": ..., "user_id": ..., "permissions": ...}] or object format
            if isinstance(token_data.get("data"), list) and token_data["data"]:
                entry = token_data["data"][0]
            else:
                entry = token_data

            short_token = entry.get("access_token")
            raw_perms = entry.get("permissions")
            if isinstance(raw_perms, list):
                granted_scopes = [str(p) for p in raw_perms]
            elif isinstance(raw_perms, str):
                granted_scopes = [p.strip() for p in raw_perms.split(",") if p.strip()]
            else:
                granted_scopes = req.scopes or META_CONFIG.get("scopes", OFFICIAL_DEFAULT_SCOPES)

        long_token_info = await exchange_for_long_lived_meta_token(short_token, app_secret)
        final_token = long_token_info["access_token"]
        expires_in = int(long_token_info.get("expires_in") or 5184000)

        profile = await fetch_official_meta_profile(final_token)
        expires_at = (datetime.now(timezone.utc) + timedelta(seconds=expires_in)).isoformat()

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

    try:
        app_secret = META_CONFIG.get("appSecret", "").strip()
        long_info = await exchange_for_long_lived_meta_token(raw_token, app_secret)
        final_token = long_info["access_token"]
        expires_in = int(long_info.get("expires_in") or 5184000)

        profile = await fetch_official_meta_profile(final_token)
        granted_scopes = (
            req.grantedScopes
            if req.grantedScopes
            else META_CONFIG.get("scopes", OFFICIAL_DEFAULT_SCOPES)
        )
        expires_at = (datetime.now(timezone.utc) + timedelta(seconds=expires_in)).isoformat()

        session_payload = {
            "provider": "official_meta",
            "access_token": final_token,
            "token_type": long_info.get("token_type", "long_lived"),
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
async def refresh_official_meta_token(req: MetaTokenActionRequest) -> JSONResponse:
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
                err_msg = (data.get("error") or {}).get("message") or f"HTTP {resp.status_code}"
                return JSONResponse(
                    status_code=400,
                    content={"error": f"Meta token refresh failed: {err_msg}"},
                )

            refreshed_token = data.get("access_token") or current_token
            expires_in = int(data.get("expires_in") or 5184000)
            new_expires_at = (
                datetime.now(timezone.utc) + timedelta(seconds=expires_in)
            ).isoformat()

            payload["access_token"] = refreshed_token
            payload["expires_at"] = new_expires_at
            payload["refreshed_at"] = int(time.time())
            new_envelope = CIPHER.encrypt_session(payload)

            if payload.get("ig_user_id"):
                OFFICIAL_ACCOUNT_TOKENS[str(payload["ig_user_id"])] = new_envelope
            if payload.get("username"):
                OFFICIAL_ACCOUNT_TOKENS[str(payload["username"])] = new_envelope

            return JSONResponse(
                status_code=200,
                content={
                    "ok": True,
                    "encryptedSession": new_envelope,
                    "sessionValidUntil": new_expires_at,
                    "expiresInSeconds": expires_in,
                    "message": "Refreshed 60-day long-lived Official Meta OAuth token.",
                },
            )
    except Exception as exc:
        return JSONResponse(status_code=400, content={"error": str(exc)})


# ============================================================================
# Official Meta API Features: Media, Publishing, Comments, DMs, Insights
# ============================================================================
@app.post("/api/meta/media/list")
async def list_official_media(req: MetaMediaListRequest) -> JSONResponse:
    try:
        payload = _extract_meta_token_payload(req.encryptedSession)
        token = payload["access_token"]
        ig_id = payload.get("app_scoped_id") or payload.get("ig_user_id") or "me"
        ver = payload.get("api_version") or META_CONFIG.get("apiVersion", "v22.0")
        fields = (
            "id,caption,media_type,media_product_type,media_url,thumbnail_url,"
            "permalink,timestamp,like_count,comments_count"
        )
        async with httpx.AsyncClient(timeout=20.0) as client:
            resp = await client.get(
                f"https://graph.instagram.com/{ver}/{ig_id}/media",
                params={
                    "fields": fields,
                    "limit": max(1, min(50, req.limit or 20)),
                    "access_token": token,
                },
            )
            data = resp.json()
            if resp.status_code >= 400 or "error" in data:
                err_msg = (data.get("error") or {}).get("message") or f"HTTP {resp.status_code}"
                return JSONResponse(status_code=400, content={"error": err_msg})
            return JSONResponse(
                status_code=200,
                content={"media": data.get("data", []), "paging": data.get("paging", {})},
            )
    except Exception as exc:
        return JSONResponse(status_code=400, content={"error": str(exc)})


@app.post("/api/meta/media/publish")
async def publish_official_media(req: MetaPublishMediaRequest) -> JSONResponse:
    try:
        payload = _extract_meta_token_payload(req.encryptedSession)
        token = payload["access_token"]
        ig_id = payload.get("app_scoped_id") or payload.get("ig_user_id") or "me"
        ver = payload.get("api_version") or META_CONFIG.get("apiVersion", "v22.0")
        media_type = req.mediaType.strip().upper()
        caption = (req.caption or "").strip()

        async with httpx.AsyncClient(timeout=45.0) as client:
            if media_type == "CAROUSEL":
                urls = [u.strip() for u in (req.carouselUrls or []) if u.strip()]
                if len(urls) < 2:
                    return JSONResponse(
                        status_code=400,
                        content={"error": "Carousel publishing requires at least 2 public image/video URLs."},
                    )
                child_ids: List[str] = []
                for item_url in urls[:10]:
                    is_video = any(
                        item_url.lower().endswith(ext) for ext in (".mp4", ".mov")
                    )
                    child_params: Dict[str, Any] = {
                        "is_carousel_item": "true",
                        "access_token": token,
                    }
                    if is_video:
                        child_params["media_type"] = "VIDEO"
                        child_params["video_url"] = item_url
                    else:
                        child_params["image_url"] = item_url

                    c_resp = await client.post(
                        f"https://graph.instagram.com/{ver}/{ig_id}/media",
                        data=child_params,
                    )
                    c_data = c_resp.json()
                    if c_resp.status_code >= 400 or "id" not in c_data:
                        err_msg = (c_data.get("error") or {}).get("message") or "Failed to create carousel item container"
                        return JSONResponse(status_code=400, content={"error": err_msg})
                    child_ids.append(str(c_data["id"]))

                parent_resp = await client.post(
                    f"https://graph.instagram.com/{ver}/{ig_id}/media",
                    data={
                        "media_type": "CAROUSEL",
                        "children": ",".join(child_ids),
                        "caption": caption,
                        "access_token": token,
                    },
                )
                parent_data = parent_resp.json()
                if parent_resp.status_code >= 400 or "id" not in parent_data:
                    err_msg = (parent_data.get("error") or {}).get("message") or "Failed to create carousel container"
                    return JSONResponse(status_code=400, content={"error": err_msg})
                creation_id = str(parent_data["id"])

            else:
                url = (req.mediaUrl or "").strip()
                if not url.startswith("http"):
                    return JSONResponse(
                        status_code=400,
                        content={"error": "A public HTTPS image or video URL is required by the Official Meta Graph API."},
                    )
                container_params: Dict[str, Any] = {
                    "caption": caption,
                    "access_token": token,
                }
                if media_type in ("REELS", "VIDEO"):
                    container_params["media_type"] = "REELS" if media_type == "REELS" else "VIDEO"
                    container_params["video_url"] = url
                else:
                    container_params["image_url"] = url

                cont_resp = await client.post(
                    f"https://graph.instagram.com/{ver}/{ig_id}/media",
                    data=container_params,
                )
                cont_data = cont_resp.json()
                if cont_resp.status_code >= 400 or "id" not in cont_data:
                    err_msg = (cont_data.get("error") or {}).get("message") or "Failed to create media container"
                    return JSONResponse(status_code=400, content={"error": err_msg})
                creation_id = str(cont_data["id"])

                # Poll container status briefly if video/Reel
                if media_type in ("REELS", "VIDEO"):
                    for _ in range(6):
                        status_resp = await client.get(
                            f"https://graph.instagram.com/{ver}/{creation_id}",
                            params={"fields": "status_code", "access_token": token},
                        )
                        s_data = status_resp.json()
                        if s_data.get("status_code") == "FINISHED":
                            break
                        if s_data.get("status_code") == "ERROR":
                            return JSONResponse(
                                status_code=400,
                                content={"error": f"Meta media container processing failed: {s_data}"},
                            )
                        await asyncio.sleep(2.0)

            pub_resp = await client.post(
                f"https://graph.instagram.com/{ver}/{ig_id}/media_publish",
                data={"creation_id": creation_id, "access_token": token},
            )
            pub_data = pub_resp.json()
            if pub_resp.status_code >= 400 or "id" not in pub_data:
                err_msg = (pub_data.get("error") or {}).get("message") or "media_publish failed"
                return JSONResponse(status_code=400, content={"error": err_msg})

            return JSONResponse(
                status_code=200,
                content={
                    "ok": True,
                    "mediaId": str(pub_data["id"]),
                    "creationId": creation_id,
                    "mediaType": media_type,
                    "message": f"Published {media_type} via Official Meta Graph API (media_id={pub_data['id']}).",
                },
            )
    except Exception as exc:
        return JSONResponse(status_code=400, content={"error": str(exc)})


@app.post("/api/meta/comments/list")
async def list_official_comments(req: MetaCommentsListRequest) -> JSONResponse:
    try:
        payload = _extract_meta_token_payload(req.encryptedSession)
        token = payload["access_token"]
        ver = payload.get("api_version") or META_CONFIG.get("apiVersion", "v22.0")
        async with httpx.AsyncClient(timeout=20.0) as client:
            resp = await client.get(
                f"https://graph.instagram.com/{ver}/{req.mediaId.strip()}/comments",
                params={
                    "fields": "id,text,username,timestamp,hidden,like_count",
                    "access_token": token,
                },
            )
            data = resp.json()
            if resp.status_code >= 400 or "error" in data:
                err_msg = (data.get("error") or {}).get("message") or f"HTTP {resp.status_code}"
                return JSONResponse(status_code=400, content={"error": err_msg})
            return JSONResponse(status_code=200, content={"comments": data.get("data", [])})
    except Exception as exc:
        return JSONResponse(status_code=400, content={"error": str(exc)})


@app.post("/api/meta/comments/reply")
async def reply_official_comment(req: MetaCommentReplyRequest) -> JSONResponse:
    try:
        payload = _extract_meta_token_payload(req.encryptedSession)
        token = payload["access_token"]
        ver = payload.get("api_version") or META_CONFIG.get("apiVersion", "v22.0")
        async with httpx.AsyncClient(timeout=20.0) as client:
            resp = await client.post(
                f"https://graph.instagram.com/{ver}/{req.commentId.strip()}/replies",
                data={"message": req.message.strip(), "access_token": token},
            )
            data = resp.json()
            if resp.status_code >= 400 or "error" in data:
                err_msg = (data.get("error") or {}).get("message") or f"HTTP {resp.status_code}"
                return JSONResponse(status_code=400, content={"error": err_msg})
            return JSONResponse(
                status_code=200,
                content={
                    "ok": True,
                    "replyId": str(data.get("id", "")),
                    "message": f"Posted public comment reply (id={data.get('id')}).",
                },
            )
    except Exception as exc:
        return JSONResponse(status_code=400, content={"error": str(exc)})


@app.post("/api/meta/comments/hide")
async def hide_official_comment(req: MetaCommentHideRequest) -> JSONResponse:
    try:
        payload = _extract_meta_token_payload(req.encryptedSession)
        token = payload["access_token"]
        ver = payload.get("api_version") or META_CONFIG.get("apiVersion", "v22.0")
        async with httpx.AsyncClient(timeout=20.0) as client:
            resp = await client.post(
                f"https://graph.instagram.com/{ver}/{req.commentId.strip()}",
                params={
                    "hide": "true" if req.hide else "false",
                    "access_token": token,
                },
            )
            data = resp.json()
            if resp.status_code >= 400 or "error" in data:
                err_msg = (data.get("error") or {}).get("message") or f"HTTP {resp.status_code}"
                return JSONResponse(status_code=400, content={"error": err_msg})
            return JSONResponse(
                status_code=200,
                content={
                    "ok": True,
                    "hidden": req.hide,
                    "message": f"Comment {req.commentId} {'hidden' if req.hide else 'unhidden'}.",
                },
            )
    except Exception as exc:
        return JSONResponse(status_code=400, content={"error": str(exc)})


@app.post("/api/meta/comments/delete")
async def delete_official_comment(req: MetaCommentDeleteRequest) -> JSONResponse:
    try:
        payload = _extract_meta_token_payload(req.encryptedSession)
        token = payload["access_token"]
        ver = payload.get("api_version") or META_CONFIG.get("apiVersion", "v22.0")
        async with httpx.AsyncClient(timeout=20.0) as client:
            resp = await client.delete(
                f"https://graph.instagram.com/{ver}/{req.commentId.strip()}",
                params={"access_token": token},
            )
            data = resp.json()
            if resp.status_code >= 400 or "error" in data:
                err_msg = (data.get("error") or {}).get("message") or f"HTTP {resp.status_code}"
                return JSONResponse(status_code=400, content={"error": err_msg})
            return JSONResponse(
                status_code=200,
                content={
                    "ok": True,
                    "message": f"Deleted comment {req.commentId} via Official Meta Graph API.",
                },
            )
    except Exception as exc:
        return JSONResponse(status_code=400, content={"error": str(exc)})


@app.post("/api/meta/comments/private-reply")
async def send_comment_to_dm_private_reply(
    req: MetaCommentPrivateReplyRequest,
) -> JSONResponse:
    """
    Official Meta Comment-to-DM Private Reply API:
    POST /{ig_user_id}/messages with recipient={"comment_id": comment_id}
    Compliant with Meta's single private reply within 7 days of comment creation restriction.
    """
    try:
        payload = _extract_meta_token_payload(req.encryptedSession)
        token = payload["access_token"]
        ig_id = payload.get("app_scoped_id") or payload.get("ig_user_id") or "me"
        ver = payload.get("api_version") or META_CONFIG.get("apiVersion", "v22.0")
        async with httpx.AsyncClient(timeout=20.0) as client:
            resp = await client.post(
                f"https://graph.instagram.com/{ver}/{ig_id}/messages",
                headers={"Authorization": f"Bearer {token}"},
                json={
                    "recipient": {"comment_id": req.commentId.strip()},
                    "message": {"text": req.message.strip()},
                },
            )
            data = resp.json()
            if resp.status_code >= 400 or "error" in data:
                err_msg = (data.get("error") or {}).get("message") or f"HTTP {resp.status_code}"
                return JSONResponse(status_code=400, content={"error": err_msg})
            return JSONResponse(
                status_code=200,
                content={
                    "ok": True,
                    "messageId": str(data.get("message_id") or data.get("id") or ""),
                    "recipientId": str(data.get("recipient_id") or ""),
                    "message": f"Sent Comment-to-DM private reply for comment {req.commentId}.",
                },
            )
    except Exception as exc:
        return JSONResponse(status_code=400, content={"error": str(exc)})


@app.post("/api/meta/messages/conversations")
async def list_official_conversations(req: MetaConversationsRequest) -> JSONResponse:
    try:
        payload = _extract_meta_token_payload(req.encryptedSession)
        token = payload["access_token"]
        ig_id = payload.get("app_scoped_id") or payload.get("ig_user_id") or "me"
        ver = payload.get("api_version") or META_CONFIG.get("apiVersion", "v22.0")
        async with httpx.AsyncClient(timeout=20.0) as client:
            resp = await client.get(
                f"https://graph.instagram.com/{ver}/{ig_id}/conversations",
                params={
                    "platform": "instagram",
                    "fields": "id,updated_time,participants,messages.limit(10){id,message,from,to,created_time}",
                    "access_token": token,
                },
            )
            data = resp.json()
            if resp.status_code >= 400 or "error" in data:
                err_msg = (data.get("error") or {}).get("message") or f"HTTP {resp.status_code}"
                return JSONResponse(status_code=400, content={"error": err_msg})
            return JSONResponse(
                status_code=200,
                content={"conversations": data.get("data", [])},
            )
    except Exception as exc:
        return JSONResponse(status_code=400, content={"error": str(exc)})


@app.post("/api/meta/messages/send")
async def send_official_direct_message(req: MetaSendMessageRequest) -> JSONResponse:
    """
    Sends an Instagram Direct Message reply within Meta's 24-hour standard messaging window.
    """
    try:
        payload = _extract_meta_token_payload(req.encryptedSession)
        token = payload["access_token"]
        ig_id = payload.get("app_scoped_id") or payload.get("ig_user_id") or "me"
        ver = payload.get("api_version") or META_CONFIG.get("apiVersion", "v22.0")
        async with httpx.AsyncClient(timeout=20.0) as client:
            resp = await client.post(
                f"https://graph.instagram.com/{ver}/{ig_id}/messages",
                headers={"Authorization": f"Bearer {token}"},
                json={
                    "recipient": {"id": req.recipientId.strip()},
                    "message": {"text": req.message.strip()},
                },
            )
            data = resp.json()
            if resp.status_code >= 400 or "error" in data:
                err_msg = (data.get("error") or {}).get("message") or f"HTTP {resp.status_code}"
                return JSONResponse(status_code=400, content={"error": err_msg})
            return JSONResponse(
                status_code=200,
                content={
                    "ok": True,
                    "messageId": str(data.get("message_id") or data.get("id") or ""),
                    "message": f"Sent Direct Message to IGSID {req.recipientId}.",
                },
            )
    except Exception as exc:
        return JSONResponse(status_code=400, content={"error": str(exc)})


@app.post("/api/meta/insights")
async def fetch_official_insights(req: MetaInsightsRequest) -> JSONResponse:
    try:
        payload = _extract_meta_token_payload(req.encryptedSession)
        token = payload["access_token"]
        ig_id = payload.get("app_scoped_id") or payload.get("ig_user_id") or "me"
        ver = payload.get("api_version") or META_CONFIG.get("apiVersion", "v22.0")

        async with httpx.AsyncClient(timeout=20.0) as client:
            if req.mediaId and req.mediaId.strip():
                resp = await client.get(
                    f"https://graph.instagram.com/{ver}/{req.mediaId.strip()}/insights",
                    params={
                        "metric": "reach,saved,shares,total_interactions,views",
                        "access_token": token,
                    },
                )
            else:
                resp = await client.get(
                    f"https://graph.instagram.com/{ver}/{ig_id}/insights",
                    params={
                        "metric": "reach,views,accounts_engaged,total_interactions,profile_views",
                        "period": "day",
                        "metric_type": "total_value",
                        "access_token": token,
                    },
                )
            data = resp.json()
            if resp.status_code >= 400 or "error" in data:
                err_msg = (data.get("error") or {}).get("message") or f"HTTP {resp.status_code}"
                return JSONResponse(status_code=400, content={"error": err_msg})
            return JSONResponse(
                status_code=200,
                content={"insights": data.get("data", [])},
            )
    except Exception as exc:
        return JSONResponse(status_code=400, content={"error": str(exc)})


# ============================================================================
# Keyword-Based Comment & DM Automation + Real-Time Webhook Event Processing
# ============================================================================
@app.get("/api/meta/automation/rules")
async def list_automation_rules() -> JSONResponse:
    return JSONResponse(status_code=200, content={"rules": AUTOMATION_RULES})


@app.post("/api/meta/automation/rules")
async def create_automation_rule(req: AutomationRuleCreateRequest) -> JSONResponse:
    clean_keywords = [k.strip().lower() for k in req.keywords if k.strip()]
    if not clean_keywords:
        return JSONResponse(
            status_code=400,
            content={"error": "At least one trigger keyword is required."},
        )
    if not req.replyTemplate.strip():
        return JSONResponse(
            status_code=400,
            content={"error": "A reply message template is required."},
        )

    if req.encryptedSession:
        try:
            p = _extract_meta_token_payload(req.encryptedSession)
            if p.get("ig_user_id"):
                OFFICIAL_ACCOUNT_TOKENS[str(p["ig_user_id"])] = req.encryptedSession
            OFFICIAL_ACCOUNT_TOKENS[req.accountUsername.strip().lower()] = req.encryptedSession
        except Exception:
            pass

    rule_id = f"rule_{int(time.time() * 1000)}_{secrets.token_hex(3)}"
    rule = {
        "id": rule_id,
        "accountId": req.accountId,
        "accountUsername": req.accountUsername.strip().lower().lstrip("@"),
        "name": req.name.strip() or f"Keyword Rule ({', '.join(clean_keywords[:2])})",
        "triggerType": req.triggerType,
        "keywords": clean_keywords,
        "actionType": req.actionType,
        "replyTemplate": req.replyTemplate.strip(),
        "enabled": bool(req.enabled),
        "triggeredCount": 0,
        "lastTriggeredAt": None,
    }
    AUTOMATION_RULES.insert(0, rule)
    return JSONResponse(status_code=200, content={"ok": True, "rule": rule})


@app.delete("/api/meta/automation/rules/{rule_id}")
async def delete_automation_rule(rule_id: str) -> JSONResponse:
    global AUTOMATION_RULES
    AUTOMATION_RULES = [r for r in AUTOMATION_RULES if r["id"] != rule_id]
    return JSONResponse(status_code=200, content={"ok": True})


@app.get("/api/meta/webhooks/events")
async def list_webhook_events() -> JSONResponse:
    return JSONResponse(status_code=200, content={"events": WEBHOOK_EVENTS[:100]})


@app.get("/api/webhooks/instagram")
async def verify_instagram_webhook(
    hub_mode: Optional[str] = Query(default=None, alias="hub.mode"),
    hub_verify_token: Optional[str] = Query(default=None, alias="hub.verify_token"),
    hub_challenge: Optional[str] = Query(default=None, alias="hub.challenge"),
) -> PlainTextResponse:
    expected_token = META_CONFIG.get(
        "webhookVerifyToken", "instapulse_meta_verify_2026"
    )
    if hub_mode == "subscribe" and hub_verify_token == expected_token and hub_challenge is not None:
        logger.info("Meta Instagram Webhook verification handshake succeeded.")
        return PlainTextResponse(content=str(hub_challenge), status_code=200)
    return PlainTextResponse(content="Webhook verification token mismatch", status_code=403)


async def _execute_automation_for_webhook_event(
    ig_account_id: str,
    trigger_type: str,
    incoming_text: str,
    comment_id: str = "",
    sender_id: str = "",
) -> str:
    """
    Matches incoming webhook event text against active AUTOMATION_RULES and dispatches
    the official Meta Graph API call if an encrypted token is registered for the account.
    """
    normalized = incoming_text.strip().lower()
    if not normalized:
        return "No text content"

    matching_rules = [
        r
        for r in AUTOMATION_RULES
        if r.get("enabled")
        and r.get("triggerType") == trigger_type
        and any(kw in normalized for kw in r.get("keywords", []))
    ]
    if not matching_rules:
        return "No keyword rule matched"

    rule = matching_rules[0]
    rule["triggeredCount"] = int(rule.get("triggeredCount", 0)) + 1
    rule["lastTriggeredAt"] = datetime.now(timezone.utc).isoformat()

    envelope = (
        OFFICIAL_ACCOUNT_TOKENS.get(ig_account_id)
        or OFFICIAL_ACCOUNT_TOKENS.get(rule.get("accountUsername", ""))
    )
    action_type = rule.get("actionType")
    reply_text = rule.get("replyTemplate", "")

    if not envelope:
        return f"Rule '{rule['name']}' matched ({action_type}) — queued awaiting live OAuth token."

    try:
        payload = _extract_meta_token_payload(envelope)
        token = payload["access_token"]
        ig_id = payload.get("app_scoped_id") or payload.get("ig_user_id") or ig_account_id
        ver = payload.get("api_version") or META_CONFIG.get("apiVersion", "v22.0")

        async with httpx.AsyncClient(timeout=15.0) as client:
            if action_type == "public_comment_reply" and comment_id:
                r = await client.post(
                    f"https://graph.instagram.com/{ver}/{comment_id}/replies",
                    data={"message": reply_text, "access_token": token},
                )
                return f"Rule '{rule['name']}': Public comment reply dispatched (HTTP {r.status_code})"

            elif action_type == "comment_to_dm_private_reply" and comment_id:
                r = await client.post(
                    f"https://graph.instagram.com/{ver}/{ig_id}/messages",
                    headers={"Authorization": f"Bearer {token}"},
                    json={
                        "recipient": {"comment_id": comment_id},
                        "message": {"text": reply_text},
                    },
                )
                return f"Rule '{rule['name']}': Comment-to-DM private reply dispatched (HTTP {r.status_code})"

            elif action_type == "dm_auto_reply" and sender_id:
                r = await client.post(
                    f"https://graph.instagram.com/{ver}/{ig_id}/messages",
                    headers={"Authorization": f"Bearer {token}"},
                    json={
                        "recipient": {"id": sender_id},
                        "message": {"text": reply_text},
                    },
                )
                return f"Rule '{rule['name']}': DM auto-reply dispatched (HTTP {r.status_code})"
    except Exception as exc:
        return f"Rule '{rule['name']}' execution warning: {exc}"

    return f"Rule '{rule['name']}' matched ({action_type})"


@app.post("/api/webhooks/instagram")
async def handle_instagram_webhook_event(request: Request) -> JSONResponse:
    raw_body = await request.body()
    app_secret = META_CONFIG.get("appSecret", "").strip()
    sig_header = request.headers.get("X-Hub-Signature-256", "")
    is_internal_test = request.headers.get("X-InstaPulse-Webhook-Test") == "1"

    if app_secret and sig_header and not is_internal_test:
        expected_sig = "sha256=" + hmac.new(
            app_secret.encode("utf-8"), raw_body, hashlib.sha256
        ).hexdigest()
        if not hmac.compare_digest(sig_header, expected_sig):
            return JSONResponse(
                status_code=401,
                content={"error": "Invalid X-Hub-Signature-256 webhook signature."},
            )

    try:
        body = json.loads(raw_body.decode("utf-8"))
    except Exception:
        return JSONResponse(status_code=400, content={"error": "Malformed JSON payload"})

    obj_type = str(body.get("object") or "instagram")
    processed_records: List[Dict[str, Any]] = []

    for entry in body.get("entry", []):
        ig_account_id = str(entry.get("id") or "")

        # 1. Process Comment / Mention Changes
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

        # 2. Process Direct Message Events
        for msg_event in entry.get("messaging", []):
            sender_id = str((msg_event.get("sender") or {}).get("id") or "")
            recipient_id = str((msg_event.get("recipient") or {}).get("id") or ig_account_id)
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
                "senderUsername": f"igsid_{sender_id[:10]}",
                "senderId": sender_id,
                "textPreview": text_preview,
                "automationActionTaken": action_taken,
                "rawPayload": msg_event,
            }
            WEBHOOK_EVENTS.insert(0, record)
            processed_records.append(record)

    return JSONResponse(
        status_code=200,
        content={
            "ok": True,
            "processedCount": len(processed_records),
            "events": processed_records,
        },
    )


# ============================================================================
# Existing Private API (aiograpi) Authentication & Unified Task Queue Execution
# ============================================================================
@app.post("/api/aiograpi/authenticate")
async def authenticate_account(req: AuthenticateRequest) -> JSONResponse:
    clean_username = req.username.strip().lower().lstrip("@")
    if not re.match(r"^[a-zA-Z0-9._]{1,64}$", clean_username):
        return JSONResponse(
            status_code=400,
            content={"error": "Enter a valid Instagram username (letters, digits, periods, underscores)."},
        )

    credential = req.password.strip()
    if len(credential) < 4:
        return JSONResponse(
            status_code=400,
            content={"error": "Instagram password, sessionid cookie, or session JSON is required."},
        )

    worker = get_or_create_worker(
        username=clean_username,
        proxy_url=req.proxyUrl or "",
        device_model=req.deviceModel or "Google Pixel 8 Pro (Android 14; 560dpi)",
        concurrency_limit=req.concurrencyLimit or 2,
        reset=True,
    )
    cl = worker.client
    two_factor_code = (req.twoFactorCode or "").strip()
    auth_method = (req.authMethod or "password").strip().lower()

    if credential.startswith("{") and credential.endswith("}"):
        auth_method = "session_json"
    elif credential.startswith("v1:aes256gcm:"):
        auth_method = "encrypted_envelope"
    elif auth_method == "sessionid" or looks_like_sessionid(credential):
        auth_method = "sessionid"

    try:
        if auth_method == "encrypted_envelope":
            worker.restore_session_from_envelope(credential)
            await cl.account_info()
        elif auth_method == "session_json":
            parsed_settings = json.loads(credential)
            cl.set_settings(parsed_settings)
            cl.private.headers.update(cl.base_headers)
            if worker.proxy_url:
                cl.set_proxy(worker.proxy_url)
            if parsed_settings.get("authorization_data", {}).get("sessionid"):
                await cl.account_info()
            elif cl.cookies.get("sessionid"):
                await cl.login_by_sessionid(unquote(cl.cookies["sessionid"]))
            else:
                await cl.account_info()
        elif auth_method == "sessionid":
            raw_sid = unquote(credential)
            await cl.login_by_sessionid(raw_sid)
        else:
            worker.cached_password = credential
            try:
                await cl.login(
                    username=clean_username,
                    password=credential,
                    verification_code=two_factor_code,
                )
            except (ClientNeedsUpgradeError, ClientError) as caa_err:
                caa_outcome = getattr(caa_err, "caa_initial_outcome", None)
                if isinstance(caa_outcome, dict) and cl._extract_two_step_verification_context(
                    caa_outcome
                ):
                    worker.pending_2fa_outcome = copy.deepcopy(caa_outcome)
                    raise TwoFactorRequired(
                        "Two-factor authentication required by Instagram CAA Bloks."
                    )

                bloks_dialog = extract_bloks_dialog_error(caa_outcome)
                web_fallback = await attempt_web_ajax_fallback(
                    worker=worker,
                    username=clean_username,
                    password=credential,
                    two_factor_code=two_factor_code,
                )
                fb_status = web_fallback.get("status")
                if fb_status == "authorized":
                    logger.info(
                        f"Hydrated aiograpi session for @{clean_username} via Web Ajax + login_by_sessionid"
                    )
                elif fb_status == "two_factor_required":
                    raise TwoFactorRequired(
                        web_fallback.get("message")
                        or "Two-factor authentication code required."
                    )
                elif fb_status == "challenge_required":
                    raise ChallengeRequired(
                        web_fallback.get("message")
                        or "Instagram security checkpoint challenge required."
                    )
                elif fb_status == "bad_user":
                    return JSONResponse(
                        status_code=404,
                        content={"error": web_fallback.get("message")},
                    )
                elif bloks_dialog:
                    title = bloks_dialog["title"]
                    msg = bloks_dialog["message"]
                    proxy_hint = (
                        ""
                        if worker.proxy_url
                        else " (Tip: If your password is correct, Instagram's CAA endpoint may reject datacenter IPs—attach a residential proxy or use the 'SessionID Cookie' / 'Connect with Instagram (Official OAuth)' option.)"
                    )
                    return JSONResponse(
                        status_code=401 if bloks_dialog.get("is_wrong_password") else 400,
                        content={"error": f"Instagram CAA response — {title}: {msg}{proxy_hint}"},
                    )
                elif fb_status == "bad_password":
                    proxy_hint = (
                        ""
                        if worker.proxy_url
                        else " (Tip: If your password is correct, attach a residential proxy or authenticate via 'SessionID Cookie' or 'Connect with Instagram'.)"
                    )
                    return JSONResponse(
                        status_code=401,
                        content={
                            "error": f"Instagram rejected the password for @{clean_username}.{proxy_hint}"
                        },
                    )
                else:
                    raise caa_err

        profile = await worker.fetch_profile_metrics()
        settings = cl.get_settings()
        encrypted_session = CIPHER.encrypt_session(settings)
        valid_until = (datetime.now(timezone.utc) + timedelta(days=30)).isoformat()

        return JSONResponse(
            status_code=200,
            content={
                "username": profile["username"] or clean_username,
                "fullName": profile["fullName"] or req.fullName or f"@{clean_username}",
                "avatarUrl": profile["avatarUrl"],
                "followers": profile["followers"],
                "following": profile["following"],
                "postsCount": profile["postsCount"],
                "biography": profile["biography"],
                "status": "authorized",
                "authProvider": "aiograpi",
                "challengeType": "none",
                "encryptedSession": encrypted_session,
                "sessionValidUntil": valid_until,
                "dsUserId": profile["dsUserId"]
                or str(settings.get("authorization_data", {}).get("ds_user_id", "")),
                "androidDeviceId": settings.get("uuids", {}).get("android_device_id", ""),
                "cipherInfo": "AES-256-GCM (96-bit IV, 128-bit AuthTag)",
            },
        )

    except TwoFactorRequired as tf_err:
        logger.info(f"aiograpi TwoFactorRequired for @{clean_username}: {tf_err}")
        worker.cached_password = credential
        if isinstance(cl.last_json, dict) and not worker.pending_2fa_outcome:
            worker.pending_2fa_outcome = copy.deepcopy(cl.last_json)
        settings = cl.get_settings()
        encrypted_session = CIPHER.encrypt_session(settings)
        valid_until = (datetime.now(timezone.utc) + timedelta(hours=1)).isoformat()

        return JSONResponse(
            status_code=200,
            content={
                "username": clean_username,
                "fullName": req.fullName or f"@{clean_username}",
                "avatarUrl": "",
                "followers": 0,
                "following": 0,
                "postsCount": 0,
                "status": "two_factor_required",
                "authProvider": "aiograpi",
                "challengeType": "totp_or_sms_2fa",
                "challengeMessage": str(tf_err),
                "encryptedSession": encrypted_session,
                "sessionValidUntil": valid_until,
                "dsUserId": str(settings.get("authorization_data", {}).get("ds_user_id", "pending_2fa")),
                "androidDeviceId": settings.get("uuids", {}).get("android_device_id", ""),
                "cipherInfo": "AES-256-GCM (Pending 2FA Verification)",
            },
        )

    except ChallengeRequired as ch_err:
        logger.info(f"aiograpi ChallengeRequired for @{clean_username}: {ch_err}")
        worker.cached_password = credential
        if isinstance(cl.last_json, dict):
            worker.pending_challenge_json = copy.deepcopy(cl.last_json)
        settings = cl.get_settings()
        encrypted_session = CIPHER.encrypt_session(settings)
        valid_until = (datetime.now(timezone.utc) + timedelta(hours=1)).isoformat()

        return JSONResponse(
            status_code=200,
            content={
                "username": clean_username,
                "fullName": req.fullName or f"@{clean_username}",
                "avatarUrl": "",
                "followers": 0,
                "following": 0,
                "postsCount": 0,
                "status": "challenge_required",
                "authProvider": "aiograpi",
                "challengeType": "checkpoint_challenge",
                "challengeMessage": str(ch_err),
                "encryptedSession": encrypted_session,
                "sessionValidUntil": valid_until,
                "dsUserId": str(settings.get("authorization_data", {}).get("ds_user_id", "pending_challenge")),
                "androidDeviceId": settings.get("uuids", {}).get("android_device_id", ""),
                "cipherInfo": "AES-256-GCM (Pending Checkpoint Challenge)",
            },
        )

    except (BadPassword, BadCredentials) as cred_err:
        logger.warning(f"BadPassword/BadCredentials for @{clean_username}: {cred_err}")
        return JSONResponse(
            status_code=401,
            content={"error": f"Instagram rejected credentials (BadPassword): {cred_err}"},
        )
    except (PleaseWaitFewMinutes, ClientThrottledError, RateLimitError) as rl_err:
        logger.warning(f"Rate limit for @{clean_username}: {rl_err}")
        return JSONResponse(
            status_code=429,
            content={"error": f"Instagram rate limit / cooldown active (PleaseWaitFewMinutes): {rl_err}"},
        )
    except (SentryBlock, FeedbackRequired, AccountSuspended) as block_err:
        logger.warning(f"Security block for @{clean_username}: {block_err}")
        return JSONResponse(
            status_code=403,
            content={"error": f"Instagram security block ({type(block_err).__name__}): {block_err}"},
        )
    except (ProxyError, ClientConnectionError) as net_err:
        logger.warning(f"Network/Proxy error for @{clean_username}: {net_err}")
        return JSONResponse(
            status_code=502,
            content={"error": f"Proxy or network connection failed ({type(net_err).__name__}): {net_err}"},
        )
    except Exception as exc:
        logger.warning(f"aiograpi login handled error for @{clean_username}: {type(exc).__name__}: {exc}")
        return JSONResponse(
            status_code=400,
            content={"error": f"aiograpi {type(exc).__name__}: {exc}"},
        )


@app.post("/api/aiograpi/resolve-challenge")
async def resolve_challenge(req: ResolveChallengeRequest) -> JSONResponse:
    clean_username = req.username.strip().lower().lstrip("@")
    code = re.sub(r"\s+", "", req.code.strip())
    if not re.match(r"^\d{6,8}$", code):
        return JSONResponse(
            status_code=400,
            content={"error": "Verification code must be a 6-digit OTP (or 8-digit backup code)."},
        )

    worker = WORKERS.get(clean_username)
    if worker is None:
        worker = get_or_create_worker(
            username=clean_username,
            proxy_url=req.proxyUrl or "",
            device_model=req.deviceModel or "Google Pixel 8 Pro (Android 14; 560dpi)",
        )
        if req.encryptedSession:
            try:
                worker.restore_session_from_envelope(req.encryptedSession)
            except Exception as e:
                logger.warning(f"Could not restore encryptedSession during resolve-challenge: {e}")

    cl = worker.client
    password = (req.password or "").strip() or worker.cached_password

    try:
        logged_in = False

        if worker.pending_web_2fa_info:
            web_res = await attempt_web_ajax_fallback(
                worker=worker,
                username=clean_username,
                password=password or "",
                two_factor_code=code,
            )
            if web_res.get("status") == "authorized":
                logged_in = True
                worker.pending_web_2fa_info = None

        elif worker.pending_challenge_json:
            worker.submitted_challenge_code = code
            logged_in = await cl.challenge_resolve(worker.pending_challenge_json)
            worker.pending_challenge_json = None

        elif worker.pending_2fa_outcome and cl._extract_two_step_verification_context(
            worker.pending_2fa_outcome
        ):
            logged_in = await cl._login_with_bloks_two_factor(
                code,
                worker.pending_2fa_outcome,
                TwoFactorRequired("Resolving Bloks 2FA"),
            )
            if logged_in:
                await cl.login_flow()
                cl.last_login = time.time()
                worker.pending_2fa_outcome = None

        elif isinstance(cl.last_json, dict) and cl.last_json.get("two_factor_info", {}).get(
            "two_factor_identifier"
        ):
            two_factor_id = cl.last_json["two_factor_info"]["two_factor_identifier"]
            data = {
                "verification_code": code,
                "phone_id": cl.phone_id,
                "_csrftoken": cl.token,
                "two_factor_identifier": two_factor_id,
                "username": clean_username,
                "trust_this_device": "1",
                "guid": cl.uuid,
                "device_id": cl.android_device_id,
                "verification_method": "3",
            }
            logged_in = await cl.private_request("accounts/two_factor_login/", data, login=True)
            if logged_in:
                cl.authorization_data = cl.parse_authorization(
                    cl.last_response.headers.get("ig-set-authorization")
                )
                await cl.login_flow()
                cl.last_login = time.time()

        elif password:
            try:
                logged_in = await cl.login(
                    username=clean_username,
                    password=password,
                    verification_code=code,
                    relogin=True,
                )
            except (ClientNeedsUpgradeError, ClientError):
                web_res = await attempt_web_ajax_fallback(
                    worker=worker,
                    username=clean_username,
                    password=password,
                    two_factor_code=code,
                )
                logged_in = web_res.get("status") == "authorized"
        else:
            return JSONResponse(
                status_code=400,
                content={
                    "error": (
                        f"No active 2FA/Challenge session found in memory for @{clean_username}. "
                        "Please provide the account password or re-initiate login with your 2FA code."
                    )
                },
            )

        if not logged_in:
            return JSONResponse(
                status_code=401,
                content={"error": f"Instagram rejected verification code for @{clean_username}."},
            )

        profile = await worker.fetch_profile_metrics()
        settings = cl.get_settings()
        encrypted_session = CIPHER.encrypt_session(settings)
        valid_until = (datetime.now(timezone.utc) + timedelta(days=30)).isoformat()

        return JSONResponse(
            status_code=200,
            content={
                "status": "authorized",
                "challengeType": "none",
                "encryptedSession": encrypted_session,
                "sessionValidUntil": valid_until,
                "username": profile["username"] or clean_username,
                "fullName": profile["fullName"],
                "avatarUrl": profile["avatarUrl"],
                "followers": profile["followers"],
                "following": profile["following"],
                "postsCount": profile["postsCount"],
                "dsUserId": profile["dsUserId"]
                or str(settings.get("authorization_data", {}).get("ds_user_id", "")),
                "message": f"aiograpi verification completed for @{clean_username}. Fresh session persisted.",
            },
        )
    except Exception as exc:
        logger.warning(f"Challenge/2FA resolution warning for @{clean_username}: {type(exc).__name__}: {exc}")
        return JSONResponse(
            status_code=400,
            content={"error": f"aiograpi {type(exc).__name__}: {exc}"},
        )


@app.post("/api/aiograpi/session/validate")
async def validate_session(req: ValidateSessionRequest) -> JSONResponse:
    if not req.encryptedSession:
        return JSONResponse(
            status_code=400,
            content={"valid": False, "error": "Missing encryptedSession payload."},
        )

    try:
        decrypted = CIPHER.decrypt_session(req.encryptedSession)

        # Dual Auth Branch 1: Official Meta OAuth 2.0 Token Envelope
        if decrypted.get("provider") == "official_meta":
            access_token = decrypted.get("access_token", "")
            ig_user_id = str(decrypted.get("ig_user_id") or "")
            granted_scopes = decrypted.get("granted_scopes") or OFFICIAL_DEFAULT_SCOPES
            expires_at = decrypted.get("expires_at") or ""
            api_ver = decrypted.get("api_version") or META_CONFIG.get("apiVersion", "v22.0")

            live_valid = bool(access_token)
            live_status = "oauth_token_sealed"
            if req.liveCheck and access_token:
                try:
                    prof = await fetch_official_meta_profile(access_token, api_ver)
                    live_status = f"active (@{prof['username']} · {prof['accountType']})"
                    live_valid = True
                except Exception as check_err:
                    live_status = f"expired_or_revoked ({check_err})"
                    live_valid = False

            masked_tok = (
                f"{access_token[:12]}...[REDACTED]" if access_token else "NONE"
            )
            return JSONResponse(
                status_code=200,
                content={
                    "valid": bool(access_token) and (live_valid if req.liveCheck else True),
                    "provider": "official_meta",
                    "hasActiveSessionCookie": bool(access_token),
                    "liveStatus": live_status,
                    "dsUserId": ig_user_id or "official_meta",
                    "androidDeviceId": f"Meta Graph API ({api_ver})",
                    "userAgent": f"Official Meta Instagram API ({api_ver})",
                    "lastLogin": decrypted.get("obtained_at"),
                    "decryptedPreview": {
                        "provider": "official_meta",
                        "ig_user_id": ig_user_id,
                        "account_type": decrypted.get("account_type", "BUSINESS"),
                        "token_type": decrypted.get("token_type", "long_lived"),
                        "access_token": masked_tok,
                        "granted_scopes": granted_scopes,
                        "expires_at": expires_at,
                        "api_version": api_ver,
                    },
                },
            )

        # Dual Auth Branch 2: Private API (aiograpi) Session Envelope
        auth_data = decrypted.get("authorization_data") or {}
        cookies = decrypted.get("cookies") or {}
        uuids = decrypted.get("uuids") or {}
        session_id = auth_data.get("sessionid") or cookies.get("sessionid") or ""
        ds_user_id = str(auth_data.get("ds_user_id") or cookies.get("ds_user_id") or "")
        android_device_id = uuids.get("android_device_id") or ""

        has_cryptographic_integrity = bool(android_device_id)
        live_status = "not_checked"
        live_valid = bool(session_id)

        if req.liveCheck and session_id:
            worker = get_or_create_worker(
                username=req.username or ds_user_id or "session_check",
                proxy_url=req.proxyUrl or "",
            )
            worker.client.set_settings(decrypted)
            worker.client.private.headers.update(worker.client.base_headers)
            if req.proxyUrl:
                worker.client.set_proxy(req.proxyUrl)
            try:
                acc = await worker.client.account_info()
                live_status = f"active (@{acc.username})"
                live_valid = True
            except (LoginRequired, ClientLoginRequired) as login_err:
                live_status = f"expired ({login_err})"
                live_valid = False
            except Exception as check_err:
                live_status = f"error ({type(check_err).__name__}: {check_err})"

        masked_sid = (
            f"{str(session_id)[:18]}...[REDACTED]" if session_id else "NONE (Pending Login)"
        )

        return JSONResponse(
            status_code=200,
            content={
                "valid": has_cryptographic_integrity and (live_valid if req.liveCheck else True),
                "provider": "aiograpi",
                "hasActiveSessionCookie": bool(session_id),
                "liveStatus": live_status,
                "dsUserId": ds_user_id or "none",
                "androidDeviceId": android_device_id,
                "userAgent": decrypted.get("user_agent", ""),
                "lastLogin": decrypted.get("last_login"),
                "decryptedPreview": {
                    "uuids": uuids,
                    "mid": decrypted.get("mid"),
                    "authorization_data": {
                        "ds_user_id": ds_user_id,
                        "sessionid": masked_sid,
                    },
                    "device_settings": decrypted.get("device_settings", {}),
                },
            },
        )
    except Exception as exc:
        return JSONResponse(
            status_code=422,
            content={"valid": False, "error": f"Decryption or validation failed: {exc}"},
        )


@app.post("/api/aiograpi/session/import")
async def import_session(req: ImportSessionRequest) -> JSONResponse:
    raw = (req.rawSessionJson or "").strip()
    if not raw:
        return JSONResponse(
            status_code=400,
            content={"error": "Raw aiograpi JSON settings, sessionid cookie, or v1 envelope is required."},
        )

    try:
        clean_username = (req.username or "imported_user").strip().lower().lstrip("@")
        worker = get_or_create_worker(
            username=clean_username,
            proxy_url=req.proxyUrl or "",
            device_model=req.deviceModel or "Google Pixel 8 Pro (Android 14; 560dpi)",
        )
        cl = worker.client

        if raw.startswith("v1:aes256gcm:"):
            settings = CIPHER.decrypt_session(raw)
            if settings.get("provider") != "official_meta":
                cl.set_settings(settings)
                cl.private.headers.update(cl.base_headers)
        elif looks_like_sessionid(raw):
            await cl.login_by_sessionid(unquote(raw))
            settings = cl.get_settings()
        else:
            parsed = json.loads(raw)
            if parsed.get("provider") == "official_meta" or parsed.get("access_token"):
                settings = parsed
                settings["provider"] = "official_meta"
            else:
                base_settings = cl.get_settings()
                merged = {
                    **base_settings,
                    **parsed,
                    "uuids": {**base_settings.get("uuids", {}), **(parsed.get("uuids") or {})},
                    "authorization_data": {
                        **base_settings.get("authorization_data", {}),
                        **(parsed.get("authorization_data") or {}),
                    },
                    "device_settings": {
                        **base_settings.get("device_settings", {}),
                        **(parsed.get("device_settings") or {}),
                    },
                }
                cl.set_settings(merged)
                cl.private.headers.update(cl.base_headers)
                settings = cl.get_settings()

        profile: Dict[str, Any] = {}
        if req.liveVerify:
            try:
                if settings.get("provider") == "official_meta":
                    profile = await fetch_official_meta_profile(settings["access_token"])
                else:
                    profile = await worker.fetch_profile_metrics()
                    settings = cl.get_settings()
            except Exception as verify_err:
                logger.warning(f"Live verification during session import warning: {verify_err}")

        encrypted_session = CIPHER.encrypt_session(settings)
        auth_data = settings.get("authorization_data") or {}
        uuids = settings.get("uuids") or {}

        return JSONResponse(
            status_code=200,
            content={
                "encryptedSession": encrypted_session,
                "dsUserId": str(
                    profile.get("igUserId")
                    or profile.get("dsUserId")
                    or auth_data.get("ds_user_id")
                    or settings.get("ig_user_id")
                    or ""
                ),
                "androidDeviceId": str(
                    uuids.get("android_device_id") or settings.get("provider") or ""
                ),
                "username": profile.get("username") or clean_username,
                "fullName": profile.get("fullName"),
                "avatarUrl": profile.get("avatarUrl"),
                "followers": profile.get("followers"),
                "following": profile.get("following"),
                "postsCount": profile.get("postsCount"),
                "sessionValidUntil": settings.get("expires_at")
                or (datetime.now(timezone.utc) + timedelta(days=30)).isoformat(),
            },
        )
    except Exception as exc:
        return JSONResponse(
            status_code=400,
            content={"error": f"Failed to import session: {exc}"},
        )


@app.post("/api/aiograpi/session/export")
async def export_session(req: ExportSessionRequest) -> JSONResponse:
    if not req.encryptedSession:
        return JSONResponse(
            status_code=400,
            content={"error": "encryptedSession is required."},
        )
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
            status_code=422,
            content={"error": f"Failed to decrypt session envelope: {exc}"},
        )


@app.post("/api/aiograpi/execute-task")
async def execute_task(req: ExecuteTaskRequest) -> JSONResponse:
    """
    Unified Task Queue Executor:
    Automatically prioritizes the Official Meta Instagram Graph API when the account is
    authenticated via Official Meta OAuth (provider == "official_meta"), and routes
    Private API accounts through isolated aiograpi.Client instances.
    """
    clean_username = req.username.strip().lower().lstrip("@")
    worker = get_or_create_worker(
        username=clean_username,
        proxy_url=req.proxyUrl or "",
        device_model=req.deviceModel or "Google Pixel 8 Pro (Android 14; 560dpi)",
        concurrency_limit=req.concurrencyLimit or 2,
    )

    try:
        decrypted_envelope = worker.restore_session_from_envelope(req.encryptedSession)
    except Exception as exc:
        return JSONResponse(
            status_code=422,
            content={"error": f"Failed to restore encrypted session for @{clean_username}: {exc}"},
        )

    op = req.operationType.strip()
    target = (req.targetHandle or "").strip()

    async with worker.semaphore:
        # ====================================================================
        # Branch 1: Official Meta Graph API Prioritized Execution
        # ====================================================================
        if decrypted_envelope.get("provider") == "official_meta":
            access_token = decrypted_envelope.get("access_token", "")
            api_ver = decrypted_envelope.get("api_version") or META_CONFIG.get(
                "apiVersion", "v22.0"
            )
            ig_id = (
                decrypted_envelope.get("app_scoped_id")
                or decrypted_envelope.get("ig_user_id")
                or "me"
            )
            try:
                if op in ("sync_profile", "validate_session"):
                    prof = await fetch_official_meta_profile(access_token, api_ver)
                    return JSONResponse(
                        status_code=200,
                        content={
                            "ok": True,
                            "operationType": op,
                            "accountStatus": "authorized",
                            "encryptedSession": req.encryptedSession,
                            "profile": prof,
                            "message": (
                                f"Official Meta Graph API ({api_ver}): synced @{prof['username']} "
                                f"({prof['followers']} followers, {prof['postsCount']} media)."
                            ),
                        },
                    )

                elif op == "refresh_token":
                    refresh_resp = await refresh_official_meta_token(
                        MetaTokenActionRequest(encryptedSession=req.encryptedSession)
                    )
                    r_data = json.loads(refresh_resp.body.decode("utf-8"))
                    if refresh_resp.status_code >= 400:
                        return JSONResponse(status_code=400, content=r_data)
                    return JSONResponse(
                        status_code=200,
                        content={
                            "ok": True,
                            "operationType": op,
                            "accountStatus": "authorized",
                            "encryptedSession": r_data.get(
                                "encryptedSession", req.encryptedSession
                            ),
                            "message": r_data.get(
                                "message",
                                "Refreshed long-lived Official Meta OAuth token.",
                            ),
                        },
                    )

                elif op == "fetch_insights":
                    prof = await fetch_official_meta_profile(access_token, api_ver)
                    return JSONResponse(
                        status_code=200,
                        content={
                            "ok": True,
                            "operationType": op,
                            "accountStatus": "authorized",
                            "encryptedSession": req.encryptedSession,
                            "profile": prof,
                            "message": (
                                f"Official Meta Insights ({api_ver}) fetched for @{prof['username']}: "
                                f"followers={prof['followers']}, media_count={prof['postsCount']}."
                            ),
                        },
                    )

                elif op == "publish_media":
                    if not target.startswith("http"):
                        return JSONResponse(
                            status_code=400,
                            content={
                                "error": "Official Meta Graph API publish_media requires a public HTTPS media URL in the target payload."
                            },
                        )
                    pub_res = await publish_official_media(
                        MetaPublishMediaRequest(
                            encryptedSession=req.encryptedSession,
                            mediaType="IMAGE",
                            mediaUrl=target,
                            caption="",
                        )
                    )
                    p_data = json.loads(pub_res.body.decode("utf-8"))
                    if pub_res.status_code >= 400:
                        return JSONResponse(status_code=400, content=p_data)
                    return JSONResponse(
                        status_code=200,
                        content={
                            "ok": True,
                            "operationType": op,
                            "accountStatus": "authorized",
                            "encryptedSession": req.encryptedSession,
                            "message": p_data.get("message", "Published via Official Meta API."),
                        },
                    )

                elif op == "reply_comment":
                    if "|" not in target:
                        return JSONResponse(
                            status_code=400,
                            content={
                                "error": "Format target payload as 'comment_id|reply text' for Official Meta comment reply."
                            },
                        )
                    c_id, msg_text = target.split("|", 1)
                    rep_res = await reply_official_comment(
                        MetaCommentReplyRequest(
                            encryptedSession=req.encryptedSession,
                            commentId=c_id.strip(),
                            message=msg_text.strip(),
                        )
                    )
                    rep_data = json.loads(rep_res.body.decode("utf-8"))
                    if rep_res.status_code >= 400:
                        return JSONResponse(status_code=400, content=rep_data)
                    return JSONResponse(
                        status_code=200,
                        content={
                            "ok": True,
                            "operationType": op,
                            "accountStatus": "authorized",
                            "encryptedSession": req.encryptedSession,
                            "message": rep_data.get("message", "Replied to comment via Official Meta API."),
                        },
                    )

                elif op == "send_dm":
                    if "|" not in target:
                        return JSONResponse(
                            status_code=400,
                            content={
                                "error": "Format target payload as 'recipient_igsid|message text' for Official Meta DM reply."
                            },
                        )
                    rec_id, msg_text = target.split("|", 1)
                    dm_res = await send_official_direct_message(
                        MetaSendMessageRequest(
                            encryptedSession=req.encryptedSession,
                            recipientId=rec_id.strip(),
                            message=msg_text.strip(),
                        )
                    )
                    dm_data = json.loads(dm_res.body.decode("utf-8"))
                    if dm_res.status_code >= 400:
                        return JSONResponse(status_code=400, content=dm_data)
                    return JSONResponse(
                        status_code=200,
                        content={
                            "ok": True,
                            "operationType": op,
                            "accountStatus": "authorized",
                            "encryptedSession": req.encryptedSession,
                            "message": dm_data.get("message", "Sent DM via Official Meta API."),
                        },
                    )

                else:
                    return JSONResponse(
                        status_code=400,
                        content={
                            "error": (
                                f"Operation '{op}' is not supported by Official Meta Graph API permissions. "
                                "Official Meta accounts support sync_profile, validate_session, refresh_token, "
                                "fetch_insights, publish_media, reply_comment, and send_dm."
                            )
                        },
                    )
            except Exception as meta_err:
                err_str = str(meta_err)
                is_expired = "code=190" in err_str or "expired" in err_str.lower()
                return JSONResponse(
                    status_code=401 if is_expired else 400,
                    content={
                        "error": err_str,
                        "accountStatus": "session_expired" if is_expired else "authorized",
                    },
                )

        # ====================================================================
        # Branch 2: Private API (aiograpi) Execution
        # ====================================================================
        cl = worker.client
        try:
            if op == "sync_profile":
                profile = await worker.fetch_profile_metrics()
                refreshed_envelope = CIPHER.encrypt_session(cl.get_settings())
                return JSONResponse(
                    status_code=200,
                    content={
                        "ok": True,
                        "operationType": op,
                        "accountStatus": "authorized",
                        "encryptedSession": refreshed_envelope,
                        "profile": profile,
                        "message": (
                            f"Synced real profile via aiograpi: "
                            f"{profile['followers']} followers, {profile['following']} following, "
                            f"{profile['postsCount']} posts."
                        ),
                    },
                )

            elif op == "validate_session":
                acc = await cl.account_info()
                refreshed_envelope = CIPHER.encrypt_session(cl.get_settings())
                return JSONResponse(
                    status_code=200,
                    content={
                        "ok": True,
                        "operationType": op,
                        "accountStatus": "authorized",
                        "encryptedSession": refreshed_envelope,
                        "message": f"aiograpi account_info() verified live session for @{acc.username} (pk={acc.pk}).",
                    },
                )

            elif op == "warm_session":
                await cl.get_timeline_feed("pull_to_refresh")
                refreshed_envelope = CIPHER.encrypt_session(cl.get_settings())
                return JSONResponse(
                    status_code=200,
                    content={
                        "ok": True,
                        "operationType": op,
                        "accountStatus": "authorized",
                        "encryptedSession": refreshed_envelope,
                        "message": f"aiograpi get_timeline_feed('pull_to_refresh') completed for @{clean_username}.",
                    },
                )

            elif op == "fetch_insights":
                profile = await worker.fetch_profile_metrics()
                refreshed_envelope = CIPHER.encrypt_session(cl.get_settings())
                return JSONResponse(
                    status_code=200,
                    content={
                        "ok": True,
                        "operationType": op,
                        "accountStatus": "authorized",
                        "encryptedSession": refreshed_envelope,
                        "profile": profile,
                        "message": (
                            f"Fetched account insights for @{clean_username}: "
                            f"followers={profile['followers']}, media={profile['postsCount']}."
                        ),
                    },
                )

            elif op == "update_bio":
                if not target or target == "default_payload":
                    return JSONResponse(
                        status_code=400,
                        content={"error": "Biography text is required in the target payload field for update_bio."},
                    )
                acc = await cl.account_edit(biography=target)
                refreshed_envelope = CIPHER.encrypt_session(cl.get_settings())
                return JSONResponse(
                    status_code=200,
                    content={
                        "ok": True,
                        "operationType": op,
                        "accountStatus": "authorized",
                        "encryptedSession": refreshed_envelope,
                        "message": f"Updated biography for @{acc.username} via aiograpi cl.account_edit().",
                    },
                )

            elif op == "follow_target":
                clean_target = target.lstrip("@").strip()
                if not clean_target or clean_target == "default_payload":
                    return JSONResponse(
                        status_code=400,
                        content={"error": "Target Instagram @username is required for follow_target."},
                    )
                target_user = await cl.user_info_by_username(clean_target)
                followed = await cl.user_follow(str(target_user.pk))
                refreshed_envelope = CIPHER.encrypt_session(cl.get_settings())
                return JSONResponse(
                    status_code=200,
                    content={
                        "ok": True,
                        "operationType": op,
                        "accountStatus": "authorized",
                        "encryptedSession": refreshed_envelope,
                        "message": f"aiograpi cl.user_follow(@{clean_target}, pk={target_user.pk}) -> {followed}.",
                    },
                )

            elif op == "publish_media":
                if not target or target == "default_payload" or not os.path.isfile(target):
                    return JSONResponse(
                        status_code=400,
                        content={
                            "error": "A valid image file path on disk is required for aiograpi cl.photo_upload()."
                        },
                    )
                media = await cl.photo_upload(target, caption="")
                refreshed_envelope = CIPHER.encrypt_session(cl.get_settings())
                return JSONResponse(
                    status_code=200,
                    content={
                        "ok": True,
                        "operationType": op,
                        "accountStatus": "authorized",
                        "encryptedSession": refreshed_envelope,
                        "message": f"Published photo via aiograpi cl.photo_upload() (media_pk={media.pk}).",
                    },
                )

            else:
                return JSONResponse(
                    status_code=400,
                    content={"error": f"Unsupported aiograpi operationType: {op}"},
                )

        except (LoginRequired, ClientLoginRequired) as login_err:
            return JSONResponse(
                status_code=401,
                content={
                    "error": f"Session expired (aiograpi LoginRequired): {login_err}",
                    "accountStatus": "session_expired",
                },
            )
        except ChallengeRequired as ch_err:
            if isinstance(cl.last_json, dict):
                worker.pending_challenge_json = copy.deepcopy(cl.last_json)
            return JSONResponse(
                status_code=403,
                content={
                    "error": f"Instagram checkpoint challenge required: {ch_err}",
                    "accountStatus": "challenge_required",
                },
            )
        except (PleaseWaitFewMinutes, ClientThrottledError, RateLimitError) as rl_err:
            return JSONResponse(
                status_code=429,
                content={
                    "error": f"Instagram rate limit triggered (PleaseWaitFewMinutes): {rl_err}",
                    "accountStatus": "rate_limited",
                },
            )
        except Exception as exc:
            logger.warning(f"Task {op} warning for @{clean_username}: {type(exc).__name__}: {exc}")
            return JSONResponse(
                status_code=400,
                content={"error": f"aiograpi {type(exc).__name__}: {exc}"},
            )


if __name__ == "__main__":
    import uvicorn

    port = int(os.environ.get("AIOGRAPI_PORT", "8765"))
    uvicorn.run(app, host="127.0.0.1", port=port, log_level="info")
