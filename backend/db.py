import asyncio
import hashlib
import json
import logging
import os
import secrets
import ssl
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import unquote, urlparse

import aiomysql

logger = logging.getLogger("instapulse.mysql")

SCHEMA_STATEMENTS: List[str] = [
    """
    CREATE TABLE IF NOT EXISTS meta_oauth_configs (
        id VARCHAR(64) PRIMARY KEY,
        ig_app_id VARCHAR(128) NOT NULL DEFAULT '',
        ig_app_secret_encrypted TEXT NOT NULL,
        fb_app_id VARCHAR(128) NOT NULL DEFAULT '',
        fb_app_secret_encrypted TEXT NOT NULL,
        ig_redirect_uri VARCHAR(512) NOT NULL DEFAULT '',
        fb_redirect_uri VARCHAR(512) NOT NULL DEFAULT '',
        webhook_callback_url VARCHAR(512) NOT NULL DEFAULT '',
        webhook_verify_token VARCHAR(256) NOT NULL DEFAULT '',
        api_version VARCHAR(16) NOT NULL DEFAULT 'v22.0',
        app_mode ENUM('development', 'production') NOT NULL DEFAULT 'development',
        oauth_host ENUM('instagram_login', 'facebook_login') NOT NULL DEFAULT 'instagram_login',
        ig_scopes_json JSON NOT NULL,
        fb_scopes_json JSON NOT NULL,
        created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    """,
    """
    CREATE TABLE IF NOT EXISTS instagram_accounts (
        id VARCHAR(128) PRIMARY KEY,
        owner_id VARCHAR(128) NOT NULL DEFAULT 'default',
        username VARCHAR(64) NOT NULL,
        full_name VARCHAR(120) NOT NULL DEFAULT '',
        biography TEXT NULL,
        avatar_url VARCHAR(2000) NOT NULL DEFAULT '',
        followers INT UNSIGNED NOT NULL DEFAULT 0,
        following INT UNSIGNED NOT NULL DEFAULT 0,
        posts_count INT UNSIGNED NOT NULL DEFAULT 0,
        status ENUM('authorized', 'session_expired', 'rate_limited') NOT NULL DEFAULT 'authorized',
        auth_provider VARCHAR(32) NOT NULL DEFAULT 'official_meta',
        oauth_flow ENUM('instagram_login', 'facebook_login') NOT NULL DEFAULT 'instagram_login',
        ig_user_id VARCHAR(128) NOT NULL DEFAULT '',
        app_scoped_id VARCHAR(128) NOT NULL DEFAULT '',
        fb_page_id VARCHAR(128) NOT NULL DEFAULT '',
        fb_page_name VARCHAR(256) NOT NULL DEFAULT '',
        account_type VARCHAR(64) NOT NULL DEFAULT 'BUSINESS',
        granted_scopes VARCHAR(1024) NOT NULL DEFAULT '',
        device_model VARCHAR(160) NOT NULL DEFAULT '',
        encrypted_session MEDIUMTEXT NOT NULL,
        session_valid_until DATETIME(3) NOT NULL,
        concurrency_limit TINYINT UNSIGNED NOT NULL DEFAULT 4,
        rate_limit_remaining SMALLINT UNSIGNED NOT NULL DEFAULT 200,
        last_sync_at DATETIME(3) NOT NULL,
        created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
        UNIQUE KEY uq_owner_username (owner_id, username),
        INDEX idx_owner_status (owner_id, status),
        INDEX idx_ig_user_id (ig_user_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    """,
    """
    CREATE TABLE IF NOT EXISTS oauth_tokens (
        id VARCHAR(128) PRIMARY KEY,
        account_id VARCHAR(128) NOT NULL,
        owner_id VARCHAR(128) NOT NULL DEFAULT 'default',
        ig_user_id VARCHAR(128) NOT NULL DEFAULT '',
        fb_page_id VARCHAR(128) NOT NULL DEFAULT '',
        oauth_flow ENUM('instagram_login', 'facebook_login') NOT NULL DEFAULT 'instagram_login',
        token_type VARCHAR(32) NOT NULL DEFAULT 'long_lived',
        token_fingerprint CHAR(64) NOT NULL DEFAULT '',
        encrypted_access_token TEXT NOT NULL,
        encrypted_session_envelope MEDIUMTEXT NOT NULL,
        granted_scopes VARCHAR(1024) NOT NULL DEFAULT '',
        expires_at DATETIME(3) NOT NULL,
        last_refreshed_at DATETIME(3) NULL,
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        revoked_at DATETIME(3) NULL,
        created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
        CONSTRAINT fk_tokens_account FOREIGN KEY (account_id)
            REFERENCES instagram_accounts(id) ON DELETE CASCADE,
        INDEX idx_tokens_account_active (account_id, is_active),
        INDEX idx_tokens_ig_user (ig_user_id, is_active)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    """,
    """
    CREATE TABLE IF NOT EXISTS scheduled_posts (
        id VARCHAR(128) PRIMARY KEY,
        owner_id VARCHAR(128) NOT NULL DEFAULT 'default',
        account_id VARCHAR(128) NOT NULL,
        account_username VARCHAR(64) NOT NULL,
        media_type ENUM('IMAGE', 'REELS', 'VIDEO', 'CAROUSEL') NOT NULL DEFAULT 'IMAGE',
        media_url VARCHAR(2000) NOT NULL,
        carousel_urls_json JSON NULL,
        storage_message_id VARCHAR(64) NOT NULL DEFAULT '',
        caption TEXT NOT NULL,
        hashtags VARCHAR(1000) NOT NULL DEFAULT '',
        brand_tone VARCHAR(256) NOT NULL DEFAULT '',
        scheduled_for_utc DATETIME(3) NOT NULL,
        local_slot_label VARCHAR(128) NOT NULL DEFAULT '',
        timezone VARCHAR(64) NOT NULL DEFAULT 'UTC',
        slot_index TINYINT UNSIGNED NOT NULL DEFAULT 1,
        posts_per_day TINYINT UNSIGNED NOT NULL DEFAULT 1,
        status ENUM('scheduled', 'publishing', 'published', 'failed', 'paused') NOT NULL DEFAULT 'scheduled',
        published_media_id VARCHAR(128) NOT NULL DEFAULT '',
        error_message VARCHAR(512) NOT NULL DEFAULT '',
        retry_count TINYINT UNSIGNED NOT NULL DEFAULT 0,
        published_at DATETIME(3) NULL,
        created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
        CONSTRAINT fk_scheduled_account FOREIGN KEY (account_id)
            REFERENCES instagram_accounts(id) ON DELETE CASCADE,
        INDEX idx_due_schedule (status, scheduled_for_utc),
        INDEX idx_account_schedule (account_id, scheduled_for_utc)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    """,
    """
    CREATE TABLE IF NOT EXISTS published_posts (
        id VARCHAR(128) PRIMARY KEY,
        owner_id VARCHAR(128) NOT NULL DEFAULT 'default',
        account_id VARCHAR(128) NOT NULL,
        account_username VARCHAR(64) NOT NULL,
        ig_media_id VARCHAR(128) NOT NULL DEFAULT '',
        creation_id VARCHAR(128) NOT NULL DEFAULT '',
        media_type ENUM('IMAGE', 'REELS', 'VIDEO', 'CAROUSEL', 'CAROUSEL_ALBUM') NOT NULL DEFAULT 'IMAGE',
        media_url VARCHAR(2000) NOT NULL DEFAULT '',
        carousel_urls_json JSON NULL,
        permalink VARCHAR(1024) NOT NULL DEFAULT '',
        caption TEXT NOT NULL,
        hashtags VARCHAR(1000) NOT NULL DEFAULT '',
        storage_message_id VARCHAR(64) NOT NULL DEFAULT '',
        source ENUM('immediate', 'scheduled', 'synced') NOT NULL DEFAULT 'immediate',
        scheduled_post_id VARCHAR(128) NULL,
        like_count INT UNSIGNED NOT NULL DEFAULT 0,
        comments_count INT UNSIGNED NOT NULL DEFAULT 0,
        published_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
        CONSTRAINT fk_published_account FOREIGN KEY (account_id)
            REFERENCES instagram_accounts(id) ON DELETE CASCADE,
        INDEX idx_published_account_time (account_id, published_at DESC),
        INDEX idx_published_ig_media (ig_media_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    """,
    """
    CREATE TABLE IF NOT EXISTS account_tasks (
        id VARCHAR(128) PRIMARY KEY,
        owner_id VARCHAR(128) NOT NULL DEFAULT 'default',
        account_id VARCHAR(128) NOT NULL,
        account_username VARCHAR(64) NOT NULL,
        operation_type ENUM(
            'validate_session',
            'sync_profile',
            'publish_media',
            'fetch_insights',
            'refresh_token',
            'reply_comment',
            'send_dm'
        ) NOT NULL,
        target_handle VARCHAR(256) NOT NULL DEFAULT '',
        status ENUM(
            'queued',
            'running',
            'rate_limited_backoff',
            'completed',
            'failed'
        ) NOT NULL DEFAULT 'queued',
        progress TINYINT UNSIGNED NOT NULL DEFAULT 0,
        retry_count TINYINT UNSIGNED NOT NULL DEFAULT 0,
        max_retries TINYINT UNSIGNED NOT NULL DEFAULT 3,
        error_message VARCHAR(512) NOT NULL DEFAULT '',
        created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
        CONSTRAINT fk_tasks_account FOREIGN KEY (account_id)
            REFERENCES instagram_accounts(id) ON DELETE CASCADE,
        INDEX idx_account_queue (account_id, status, created_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    """,
    """
    CREATE TABLE IF NOT EXISTS meta_automation_rules (
        id VARCHAR(128) PRIMARY KEY,
        owner_id VARCHAR(128) NOT NULL DEFAULT 'default',
        account_id VARCHAR(128) NOT NULL,
        account_username VARCHAR(64) NOT NULL,
        name VARCHAR(120) NOT NULL,
        trigger_type ENUM('comment_keyword', 'dm_keyword') NOT NULL,
        keywords_json JSON NOT NULL,
        action_type ENUM('public_comment_reply', 'comment_to_dm_private_reply', 'dm_auto_reply') NOT NULL,
        reply_template VARCHAR(1000) NOT NULL,
        enabled BOOLEAN NOT NULL DEFAULT TRUE,
        triggered_count INT UNSIGNED NOT NULL DEFAULT 0,
        last_triggered_at DATETIME(3) NULL,
        created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
        INDEX idx_rules_trigger (trigger_type, enabled)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    """,
    """
    CREATE TABLE IF NOT EXISTS webhook_events (
        id VARCHAR(128) PRIMARY KEY,
        received_at DATETIME(3) NOT NULL,
        object_type VARCHAR(64) NOT NULL DEFAULT 'instagram',
        ig_account_id VARCHAR(128) NOT NULL DEFAULT '',
        field_name VARCHAR(64) NOT NULL DEFAULT 'comments',
        sender_username VARCHAR(128) NOT NULL DEFAULT '',
        sender_id VARCHAR(128) NOT NULL DEFAULT '',
        text_preview TEXT NULL,
        comment_id VARCHAR(128) NOT NULL DEFAULT '',
        media_id VARCHAR(128) NOT NULL DEFAULT '',
        automation_action_taken VARCHAR(512) NOT NULL DEFAULT '',
        raw_payload_json JSON NOT NULL,
        created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        INDEX idx_webhook_account_time (ig_account_id, received_at DESC)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    """,
    """
    CREATE TABLE IF NOT EXISTS activity_logs (
        id VARCHAR(128) PRIMARY KEY,
        owner_id VARCHAR(128) NOT NULL DEFAULT 'default',
        account_id VARCHAR(128) NOT NULL,
        account_username VARCHAR(64) NOT NULL,
        category ENUM(
            'auth',
            'session_vault',
            'task_queue',
            'rate_limit',
            'meta_oauth',
            'webhook'
        ) NOT NULL,
        severity ENUM('info', 'success', 'warning', 'error') NOT NULL DEFAULT 'info',
        message VARCHAR(512) NOT NULL,
        metadata VARCHAR(512) NOT NULL DEFAULT '',
        created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        INDEX idx_owner_created (owner_id, created_at DESC)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    """,
]


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _to_mysql_dt(value: Any, fallback: Optional[datetime] = None) -> datetime:
    if isinstance(value, datetime):
        dt = value if value.tzinfo else value.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc).replace(tzinfo=None)
    raw = str(value or "").strip()
    if raw:
        if raw.endswith("Z"):
            raw = raw[:-1] + "+00:00"
        try:
            dt = datetime.fromisoformat(raw)
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=timezone.utc)
            return dt.astimezone(timezone.utc).replace(tzinfo=None)
        except Exception:
            pass
    base = fallback or _utc_now()
    return base.astimezone(timezone.utc).replace(tzinfo=None)


def _dt_to_iso(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, datetime):
        if value.tzinfo is None:
            return value.replace(tzinfo=timezone.utc).isoformat()
        return value.astimezone(timezone.utc).isoformat()
    return str(value)


def _parse_json_col(value: Any, default: Any) -> Any:
    if value is None:
        return default
    if isinstance(value, (list, dict)):
        return value
    try:
        return json.loads(str(value))
    except Exception:
        return default


class MySQLStore:
    """
    Production MySQL 8.0+ async storage layer for InstaPulse.
    Falls back cleanly to AES-256-GCM encrypted local state ONLY when MYSQL_HOST is unset.
    """

    def __init__(self, cipher: Any) -> None:
        self._cipher = cipher
        self._pool: Optional[aiomysql.Pool] = None
        self._pool_lock = asyncio.Lock()
        self._fallback_lock = asyncio.Lock()
        self._fallback_file = os.environ.get(
            "INSTAPULSE_FALLBACK_DB_PATH", "/tmp/instapulse_fallback_db_v1.enc"
        )
        self._last_error: str = ""
        self._schema_initialized: bool = False

    def _resolve_mysql_params(self) -> Optional[Dict[str, Any]]:
        host = os.environ.get("MYSQL_HOST", "").strip()
        port_raw = os.environ.get("MYSQL_PORT", "3306").strip() or "3306"
        database = os.environ.get("MYSQL_DATABASE", "").strip()
        user = os.environ.get("MYSQL_USER", "").strip()
        password = os.environ.get("MYSQL_PASSWORD", "")
        ssl_flag = os.environ.get("MYSQL_SSL", "false").strip().lower() in (
            "1",
            "true",
            "yes",
            "require",
        )

        # Also support MYSQL_DSN / MYSQL_URL if provided
        dsn = (os.environ.get("MYSQL_DSN") or os.environ.get("MYSQL_URL") or "").strip()
        if not host and dsn:
            parsed = urlparse(dsn)
            host = parsed.hostname or ""
            port_raw = str(parsed.port or 3306)
            database = (parsed.path or "").lstrip("/")
            user = unquote(parsed.username or "")
            password = unquote(parsed.password or "")

        if not host or not database or not user:
            return None

        # Parse host:port if user included :port inside MYSQL_HOST
        if ":" in host and host.count(":") == 1:
            h_part, p_part = host.split(":", 1)
            if p_part.isdigit():
                host = h_part.strip()
                port_raw = p_part.strip()

        try:
            port = int(port_raw)
        except ValueError:
            port = 3306

        return {
            "host": host,
            "port": port,
            "db": database,
            "user": user,
            "password": password,
            "ssl": ssl_flag,
        }

    @property
    def is_mysql_configured(self) -> bool:
        return self._resolve_mysql_params() is not None

    @property
    def is_mysql_connected(self) -> bool:
        return self._pool is not None and self._schema_initialized

    @property
    def last_error(self) -> str:
        return self._last_error

    async def ensure_connected(self) -> bool:
        params = self._resolve_mysql_params()
        if params is None:
            return False

        if self._pool is not None and self._schema_initialized:
            return True

        async with self._pool_lock:
            if self._pool is not None and self._schema_initialized:
                return True

            ssl_ctx = None
            if params["ssl"]:
                ssl_ctx = ssl.create_default_context()

            try:
                self._pool = await aiomysql.create_pool(
                    host=params["host"],
                    port=params["port"],
                    user=params["user"],
                    password=params["password"],
                    db=params["db"],
                    charset="utf8mb4",
                    autocommit=True,
                    minsize=1,
                    maxsize=10,
                    pool_recycle=1800,
                    connect_timeout=10,
                    cursorclass=aiomysql.DictCursor,
                    ssl=ssl_ctx,
                )
                async with self._pool.acquire() as conn:
                    async with conn.cursor() as cur:
                        for ddl in SCHEMA_STATEMENTS:
                            await cur.execute(ddl)
                self._schema_initialized = True
                self._last_error = ""
                logger.info(
                    f"Connected to MySQL {params['host']}:{params['port']}/{params['db']} and verified 9-table InstaPulse schema."
                )
                return True
            except Exception as exc:
                self._last_error = str(exc)
                logger.error(f"MySQL connection/schema initialization failed: {exc}")
                if self._pool is not None:
                    self._pool.close()
                    await self._pool.wait_closed()
                    self._pool = None
                self._schema_initialized = False
                raise RuntimeError(f"MySQL database connection failed: {exc}") from exc

    async def close(self) -> None:
        if self._pool is not None:
            self._pool.close()
            await self._pool.wait_closed()
            self._pool = None
            self._schema_initialized = False

    async def ping(self) -> Dict[str, Any]:
        params = self._resolve_mysql_params()
        if not params:
            return {
                "configured": False,
                "connected": False,
                "backend": "local_encrypted_fallback",
                "tables": [],
            }
        try:
            await self.ensure_connected()
            assert self._pool is not None
            async with self._pool.acquire() as conn:
                async with conn.cursor() as cur:
                    await cur.execute("SHOW TABLES")
                    rows = await cur.fetchall()
            tables = [list(r.values())[0] for r in rows] if rows else []
            return {
                "configured": True,
                "connected": True,
                "backend": "mysql",
                "host": params["host"],
                "port": params["port"],
                "database": params["db"],
                "tables": tables,
            }
        except Exception as exc:
            return {
                "configured": True,
                "connected": False,
                "backend": "mysql",
                "host": params["host"],
                "port": params["port"],
                "database": params["db"],
                "error": str(exc),
                "tables": [],
            }

    # ------------------------------------------------------------------------
    # Local AES-256-GCM encrypted fallback store (used only when MYSQL_HOST unset)
    # ------------------------------------------------------------------------
    def _load_fallback_unlocked(self) -> Dict[str, Any]:
        default_state: Dict[str, Any] = {
            "meta_config": None,
            "accounts": {},
            "oauth_tokens": {},
            "scheduled_posts": [],
            "published_posts": [],
            "tasks": [],
            "automation_rules": [],
            "webhook_events": [],
            "activity_logs": [],
        }
        if os.path.isfile(self._fallback_file):
            try:
                with open(self._fallback_file, "r", encoding="utf-8") as fh:
                    raw = fh.read().strip()
                if raw:
                    loaded = self._cipher.decrypt_session(raw)
                    return {**default_state, **loaded}
            except Exception as err:
                logger.warning(f"Fallback store decrypt warning: {err}")
        return default_state

    def _save_fallback_unlocked(self, state: Dict[str, Any]) -> None:
        envelope = self._cipher.encrypt_session(state)
        with open(self._fallback_file, "w", encoding="utf-8") as fh:
            fh.write(envelope)

    # ------------------------------------------------------------------------
    # Meta OAuth Config
    # ------------------------------------------------------------------------
    async def get_meta_config(self) -> Optional[Dict[str, Any]]:
        if await self.ensure_connected():
            assert self._pool is not None
            async with self._pool.acquire() as conn:
                async with conn.cursor() as cur:
                    await cur.execute(
                        "SELECT * FROM meta_oauth_configs WHERE id = %s LIMIT 1",
                        ("default",),
                    )
                    row = await cur.fetchone()
            if not row:
                return None
            app_secret = ""
            if row.get("ig_app_secret_encrypted"):
                try:
                    app_secret = str(
                        self._cipher.decrypt_session(row["ig_app_secret_encrypted"]).get(
                            "secret", ""
                        )
                    )
                except Exception:
                    app_secret = ""
            fb_secret = ""
            if row.get("fb_app_secret_encrypted"):
                try:
                    fb_secret = str(
                        self._cipher.decrypt_session(row["fb_app_secret_encrypted"]).get(
                            "secret", ""
                        )
                    )
                except Exception:
                    fb_secret = ""
            return {
                "appId": row.get("ig_app_id", ""),
                "appSecret": app_secret,
                "fbAppId": row.get("fb_app_id", ""),
                "fbAppSecret": fb_secret,
                "redirectUri": row.get("ig_redirect_uri", ""),
                "fbRedirectUri": row.get("fb_redirect_uri", ""),
                "webhookCallbackUrl": row.get("webhook_callback_url", ""),
                "webhookVerifyToken": row.get("webhook_verify_token", ""),
                "apiVersion": row.get("api_version", "v22.0"),
                "appMode": row.get("app_mode", "development"),
                "oauthHost": row.get("oauth_host", "instagram_login"),
                "scopes": _parse_json_col(row.get("ig_scopes_json"), []),
                "fbScopes": _parse_json_col(row.get("fb_scopes_json"), []),
                "updatedAt": _dt_to_iso(row.get("updated_at")),
            }

        async with self._fallback_lock:
            state = self._load_fallback_unlocked()
            return state.get("meta_config")

    async def save_meta_config(self, cfg: Dict[str, Any]) -> None:
        if await self.ensure_connected():
            assert self._pool is not None
            ig_secret_enc = (
                self._cipher.encrypt_session({"secret": cfg.get("appSecret", "")})
                if cfg.get("appSecret")
                else ""
            )
            fb_secret_enc = (
                self._cipher.encrypt_session({"secret": cfg.get("fbAppSecret", "")})
                if cfg.get("fbAppSecret")
                else ""
            )
            async with self._pool.acquire() as conn:
                async with conn.cursor() as cur:
                    await cur.execute(
                        """
                        INSERT INTO meta_oauth_configs (
                            id, ig_app_id, ig_app_secret_encrypted, fb_app_id, fb_app_secret_encrypted,
                            ig_redirect_uri, fb_redirect_uri, webhook_callback_url, webhook_verify_token,
                            api_version, app_mode, oauth_host, ig_scopes_json, fb_scopes_json
                        ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                        ON DUPLICATE KEY UPDATE
                            ig_app_id = VALUES(ig_app_id),
                            ig_app_secret_encrypted = VALUES(ig_app_secret_encrypted),
                            fb_app_id = VALUES(fb_app_id),
                            fb_app_secret_encrypted = VALUES(fb_app_secret_encrypted),
                            ig_redirect_uri = VALUES(ig_redirect_uri),
                            fb_redirect_uri = VALUES(fb_redirect_uri),
                            webhook_callback_url = VALUES(webhook_callback_url),
                            webhook_verify_token = VALUES(webhook_verify_token),
                            api_version = VALUES(api_version),
                            app_mode = VALUES(app_mode),
                            oauth_host = VALUES(oauth_host),
                            ig_scopes_json = VALUES(ig_scopes_json),
                            fb_scopes_json = VALUES(fb_scopes_json)
                        """,
                        (
                            "default",
                            str(cfg.get("appId", ""))[:128],
                            ig_secret_enc,
                            str(cfg.get("fbAppId", ""))[:128],
                            fb_secret_enc,
                            str(cfg.get("redirectUri", ""))[:512],
                            str(cfg.get("fbRedirectUri", ""))[:512],
                            str(cfg.get("webhookCallbackUrl", ""))[:512],
                            str(cfg.get("webhookVerifyToken", ""))[:256],
                            str(cfg.get("apiVersion", "v22.0"))[:16],
                            "production" if cfg.get("appMode") == "production" else "development",
                            "facebook_login" if cfg.get("oauthHost") == "facebook_login" else "instagram_login",
                            json.dumps(cfg.get("scopes", [])),
                            json.dumps(cfg.get("fbScopes", [])),
                        ),
                    )
            return

        async with self._fallback_lock:
            state = self._load_fallback_unlocked()
            state["meta_config"] = cfg
            self._save_fallback_unlocked(state)

    # ------------------------------------------------------------------------
    # Instagram Accounts & AES-256-GCM OAuth Tokens
    # ------------------------------------------------------------------------
    def _row_to_account(self, row: Dict[str, Any]) -> Dict[str, Any]:
        return {
            "id": row["id"],
            "ownerId": row["owner_id"],
            "username": row["username"],
            "fullName": row["full_name"],
            "biography": row.get("biography") or "",
            "avatarUrl": row["avatar_url"],
            "followers": int(row["followers"] or 0),
            "following": int(row["following"] or 0),
            "postsCount": int(row["posts_count"] or 0),
            "status": row["status"],
            "authProvider": row["auth_provider"],
            "oauthFlow": row["oauth_flow"],
            "igUserId": row["ig_user_id"],
            "appScopedId": row.get("app_scoped_id") or "",
            "fbPageId": row["fb_page_id"],
            "fbPageName": row.get("fb_page_name") or "",
            "accountType": row["account_type"],
            "grantedScopes": row["granted_scopes"],
            "proxyUrl": "",
            "deviceModel": row["device_model"],
            "encryptedSession": row["encrypted_session"],
            "sessionValidUntil": _dt_to_iso(row["session_valid_until"]),
            "concurrencyLimit": int(row["concurrency_limit"] or 4),
            "rateLimitRemaining": int(row["rate_limit_remaining"] or 200),
            "challengeType": "none",
            "lastSyncAt": _dt_to_iso(row["last_sync_at"]),
            "createdAt": _dt_to_iso(row.get("created_at")),
            "updatedAt": _dt_to_iso(row.get("updated_at")),
        }

    def _extract_token_record_fields(
        self, encrypted_session: str, fallback_account: Dict[str, Any]
    ) -> Tuple[str, str, str, str]:
        try:
            payload = self._cipher.decrypt_session(encrypted_session)
            raw_token = str(payload.get("access_token") or "")
            token_type = str(payload.get("token_type") or "long_lived")[:32]
            fingerprint = (
                hashlib.sha256(raw_token.encode("utf-8")).hexdigest()
                if raw_token
                else ""
            )
            enc_access = (
                self._cipher.encrypt_session({"access_token": raw_token})
                if raw_token
                else ""
            )
            return token_type, fingerprint, enc_access, str(
                payload.get("expires_at") or fallback_account.get("sessionValidUntil") or ""
            )
        except Exception:
            return (
                "long_lived",
                "",
                "",
                str(fallback_account.get("sessionValidUntil") or ""),
            )

    async def list_accounts(self, owner_id: Optional[str] = None) -> List[Dict[str, Any]]:
        if await self.ensure_connected():
            assert self._pool is not None
            async with self._pool.acquire() as conn:
                async with conn.cursor() as cur:
                    if owner_id and owner_id != "all":
                        await cur.execute(
                            """
                            SELECT * FROM instagram_accounts
                            WHERE owner_id IN (%s, 'default', 'local_preview')
                            ORDER BY updated_at DESC
                            """,
                            (owner_id,),
                        )
                    else:
                        await cur.execute(
                            "SELECT * FROM instagram_accounts ORDER BY updated_at DESC"
                        )
                    rows = await cur.fetchall()
            return [self._row_to_account(r) for r in rows]

        async with self._fallback_lock:
            state = self._load_fallback_unlocked()
            accs = list((state.get("accounts") or {}).values())
            accs.sort(key=lambda a: str(a.get("updatedAt") or a.get("lastSyncAt") or ""), reverse=True)
            return accs

    async def get_account(self, account_id: str) -> Optional[Dict[str, Any]]:
        if await self.ensure_connected():
            assert self._pool is not None
            async with self._pool.acquire() as conn:
                async with conn.cursor() as cur:
                    await cur.execute(
                        "SELECT * FROM instagram_accounts WHERE id = %s LIMIT 1",
                        (account_id,),
                    )
                    row = await cur.fetchone()
            return self._row_to_account(row) if row else None

        async with self._fallback_lock:
            state = self._load_fallback_unlocked()
            return (state.get("accounts") or {}).get(account_id)

    async def load_active_tokens_map(self) -> Dict[str, str]:
        mapping: Dict[str, str] = {}
        if await self.ensure_connected():
            assert self._pool is not None
            async with self._pool.acquire() as conn:
                async with conn.cursor() as cur:
                    await cur.execute(
                        """
                        SELECT username, ig_user_id, encrypted_session
                        FROM instagram_accounts
                        WHERE status = 'authorized' AND encrypted_session <> ''
                        """
                    )
                    rows = await cur.fetchall()
            for r in rows:
                if r.get("ig_user_id"):
                    mapping[str(r["ig_user_id"])] = r["encrypted_session"]
                if r.get("username"):
                    mapping[str(r["username"]).lower()] = r["encrypted_session"]
            return mapping

        async with self._fallback_lock:
            state = self._load_fallback_unlocked()
            for acc in (state.get("accounts") or {}).values():
                if acc.get("status") == "authorized" and acc.get("encryptedSession"):
                    if acc.get("igUserId"):
                        mapping[str(acc["igUserId"])] = acc["encryptedSession"]
                    if acc.get("username"):
                        mapping[str(acc["username"]).lower()] = acc["encryptedSession"]
            return mapping

    async def upsert_account_and_token(
        self, account: Dict[str, Any], *, is_token_refresh: bool = False
    ) -> Dict[str, Any]:
        owner_id = str(account.get("ownerId") or "default").strip() or "default"
        username = str(account.get("username") or "").strip().lower().lstrip("@")
        ig_user_id = str(account.get("igUserId") or "").strip()
        encrypted_session = str(account.get("encryptedSession") or "")
        now_dt = _utc_now()
        valid_until_dt = _to_mysql_dt(
            account.get("sessionValidUntil"),
            fallback=now_dt + timedelta(days=60),
        )
        last_sync_dt = _to_mysql_dt(account.get("lastSyncAt"), fallback=now_dt)

        if await self.ensure_connected():
            assert self._pool is not None
            async with self._pool.acquire() as conn:
                async with conn.cursor() as cur:
                    # Resolve existing account id by id, ig_user_id, or (owner_id, username)
                    resolved_id = str(account.get("id") or "").strip()
                    if not resolved_id:
                        if ig_user_id:
                            await cur.execute(
                                "SELECT id FROM instagram_accounts WHERE ig_user_id = %s LIMIT 1",
                                (ig_user_id,),
                            )
                            existing_row = await cur.fetchone()
                            if existing_row:
                                resolved_id = existing_row["id"]
                        if not resolved_id and username:
                            await cur.execute(
                                "SELECT id FROM instagram_accounts WHERE owner_id = %s AND username = %s LIMIT 1",
                                (owner_id, username),
                            )
                            existing_row = await cur.fetchone()
                            if existing_row:
                                resolved_id = existing_row["id"]
                    if not resolved_id:
                        safe_uname = "".join(
                            c if c.isalnum() or c in ("_", "-") else "_"
                            for c in (username or "ig_user")
                        )
                        resolved_id = f"acc_meta_{safe_uname}_{secrets.token_hex(4)}"

                    status_val = str(account.get("status") or "authorized")
                    if status_val not in ("authorized", "session_expired", "rate_limited"):
                        status_val = "authorized"
                    oauth_flow = (
                        "facebook_login"
                        if account.get("oauthFlow") == "facebook_login"
                        else "instagram_login"
                    )

                    await cur.execute(
                        """
                        INSERT INTO instagram_accounts (
                            id, owner_id, username, full_name, biography, avatar_url,
                            followers, following, posts_count, status, auth_provider, oauth_flow,
                            ig_user_id, app_scoped_id, fb_page_id, fb_page_name, account_type,
                            granted_scopes, device_model, encrypted_session, session_valid_until,
                            concurrency_limit, rate_limit_remaining, last_sync_at
                        ) VALUES (
                            %s, %s, %s, %s, %s, %s,
                            %s, %s, %s, %s, %s, %s,
                            %s, %s, %s, %s, %s,
                            %s, %s, %s, %s,
                            %s, %s, %s
                        )
                        ON DUPLICATE KEY UPDATE
                            username = VALUES(username),
                            full_name = VALUES(full_name),
                            biography = VALUES(biography),
                            avatar_url = VALUES(avatar_url),
                            followers = VALUES(followers),
                            following = VALUES(following),
                            posts_count = VALUES(posts_count),
                            status = VALUES(status),
                            oauth_flow = VALUES(oauth_flow),
                            ig_user_id = VALUES(ig_user_id),
                            app_scoped_id = VALUES(app_scoped_id),
                            fb_page_id = VALUES(fb_page_id),
                            fb_page_name = VALUES(fb_page_name),
                            account_type = VALUES(account_type),
                            granted_scopes = VALUES(granted_scopes),
                            device_model = VALUES(device_model),
                            encrypted_session = VALUES(encrypted_session),
                            session_valid_until = VALUES(session_valid_until),
                            concurrency_limit = VALUES(concurrency_limit),
                            rate_limit_remaining = VALUES(rate_limit_remaining),
                            last_sync_at = VALUES(last_sync_at)
                        """,
                        (
                            resolved_id,
                            owner_id[:128],
                            username[:64],
                            str(account.get("fullName") or f"@{username}")[:120],
                            str(account.get("biography") or ""),
                            str(account.get("avatarUrl") or "")[:2000],
                            max(0, int(account.get("followers") or 0)),
                            max(0, int(account.get("following") or 0)),
                            max(0, int(account.get("postsCount") or 0)),
                            status_val,
                            "official_meta",
                            oauth_flow,
                            ig_user_id[:128],
                            str(account.get("appScopedId") or ig_user_id)[:128],
                            str(account.get("fbPageId") or "")[:128],
                            str(account.get("fbPageName") or "")[:256],
                            str(account.get("accountType") or "BUSINESS")[:64],
                            str(account.get("grantedScopes") or "")[:1024],
                            str(account.get("deviceModel") or "Official Meta Graph API")[:160],
                            encrypted_session,
                            valid_until_dt,
                            max(1, min(10, int(account.get("concurrencyLimit") or 4))),
                            max(0, int(account.get("rateLimitRemaining") or 200)),
                            last_sync_dt,
                        ),
                    )

                    if encrypted_session:
                        token_type, fingerprint, enc_access, _ = (
                            self._extract_token_record_fields(encrypted_session, account)
                        )
                        if status_val == "authorized":
                            await cur.execute(
                                """
                                UPDATE oauth_tokens
                                SET is_active = FALSE, revoked_at = CURRENT_TIMESTAMP(3)
                                WHERE account_id = %s AND is_active = TRUE
                                """,
                                (resolved_id,),
                            )
                            tok_id = f"tok_{int(now_dt.timestamp() * 1000)}_{secrets.token_hex(4)}"
                            await cur.execute(
                                """
                                INSERT INTO oauth_tokens (
                                    id, account_id, owner_id, ig_user_id, fb_page_id,
                                    oauth_flow, token_type, token_fingerprint,
                                    encrypted_access_token, encrypted_session_envelope,
                                    granted_scopes, expires_at, last_refreshed_at, is_active
                                ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, TRUE)
                                """,
                                (
                                    tok_id,
                                    resolved_id,
                                    owner_id[:128],
                                    ig_user_id[:128],
                                    str(account.get("fbPageId") or "")[:128],
                                    oauth_flow,
                                    token_type,
                                    fingerprint,
                                    enc_access,
                                    encrypted_session,
                                    str(account.get("grantedScopes") or "")[:1024],
                                    valid_until_dt,
                                    now_dt.replace(tzinfo=None) if is_token_refresh else None,
                                ),
                            )
                        else:
                            await cur.execute(
                                """
                                UPDATE oauth_tokens
                                SET is_active = FALSE, revoked_at = CURRENT_TIMESTAMP(3)
                                WHERE account_id = %s AND is_active = TRUE
                                """,
                                (resolved_id,),
                            )

                    await cur.execute(
                        "SELECT * FROM instagram_accounts WHERE id = %s LIMIT 1",
                        (resolved_id,),
                    )
                    saved_row = await cur.fetchone()
            return self._row_to_account(saved_row) if saved_row else account

        async with self._fallback_lock:
            state = self._load_fallback_unlocked()
            accs = state.setdefault("accounts", {})
            resolved_id = str(account.get("id") or "").strip()
            if not resolved_id:
                for existing in accs.values():
                    if (ig_user_id and existing.get("igUserId") == ig_user_id) or (
                        username and existing.get("username") == username
                    ):
                        resolved_id = existing["id"]
                        break
            if not resolved_id:
                resolved_id = f"acc_meta_{username or 'ig'}_{secrets.token_hex(4)}"
            now_iso = _utc_now().isoformat()
            saved = {
                **account,
                "id": resolved_id,
                "ownerId": owner_id,
                "username": username,
                "updatedAt": now_iso,
                "createdAt": account.get("createdAt") or now_iso,
            }
            accs[resolved_id] = saved
            self._save_fallback_unlocked(state)
            return saved

    async def purge_account_token(self, account_id: str) -> Optional[Dict[str, Any]]:
        expired_dt = _utc_now() - timedelta(minutes=1)
        if await self.ensure_connected():
            assert self._pool is not None
            async with self._pool.acquire() as conn:
                async with conn.cursor() as cur:
                    await cur.execute(
                        """
                        UPDATE instagram_accounts
                        SET status = 'session_expired',
                            session_valid_until = %s,
                            last_sync_at = CURRENT_TIMESTAMP(3)
                        WHERE id = %s
                        """,
                        (expired_dt.replace(tzinfo=None), account_id),
                    )
                    await cur.execute(
                        """
                        UPDATE oauth_tokens
                        SET is_active = FALSE, revoked_at = CURRENT_TIMESTAMP(3)
                        WHERE account_id = %s AND is_active = TRUE
                        """,
                        (account_id,),
                    )
                    await cur.execute(
                        "SELECT * FROM instagram_accounts WHERE id = %s LIMIT 1",
                        (account_id,),
                    )
                    row = await cur.fetchone()
            return self._row_to_account(row) if row else None

        async with self._fallback_lock:
            state = self._load_fallback_unlocked()
            acc = (state.get("accounts") or {}).get(account_id)
            if not acc:
                return None
            acc["status"] = "session_expired"
            acc["sessionValidUntil"] = expired_dt.isoformat()
            acc["lastSyncAt"] = _utc_now().isoformat()
            self._save_fallback_unlocked(state)
            return acc

    async def delete_account(self, account_id: str) -> bool:
        if await self.ensure_connected():
            assert self._pool is not None
            async with self._pool.acquire() as conn:
                async with conn.cursor() as cur:
                    await cur.execute(
                        "DELETE FROM instagram_accounts WHERE id = %s",
                        (account_id,),
                    )
                    return cur.rowcount > 0

        async with self._fallback_lock:
            state = self._load_fallback_unlocked()
            existed = account_id in (state.get("accounts") or {})
            (state.get("accounts") or {}).pop(account_id, None)
            state["scheduled_posts"] = [
                p for p in state.get("scheduled_posts", []) if p.get("accountId") != account_id
            ]
            state["tasks"] = [
                t for t in state.get("tasks", []) if t.get("accountId") != account_id
            ]
            self._save_fallback_unlocked(state)
            return existed

    # ------------------------------------------------------------------------
    # Published Posts Archive
    # ------------------------------------------------------------------------
    def _row_to_published_post(self, row: Dict[str, Any]) -> Dict[str, Any]:
        return {
            "id": row["id"],
            "ownerId": row["owner_id"],
            "accountId": row["account_id"],
            "accountUsername": row["account_username"],
            "igMediaId": row["ig_media_id"],
            "creationId": row["creation_id"],
            "mediaType": row["media_type"],
            "mediaUrl": row["media_url"],
            "carouselUrls": _parse_json_col(row.get("carousel_urls_json"), []),
            "permalink": row["permalink"],
            "caption": row["caption"],
            "hashtags": row["hashtags"],
            "storageMessageId": row["storage_message_id"],
            "source": row["source"],
            "scheduledPostId": row.get("scheduled_post_id") or "",
            "likeCount": int(row.get("like_count") or 0),
            "commentsCount": int(row.get("comments_count") or 0),
            "publishedAt": _dt_to_iso(row["published_at"]),
            "createdAt": _dt_to_iso(row.get("created_at")),
        }

    async def record_published_post(self, post: Dict[str, Any]) -> Dict[str, Any]:
        post_id = str(
            post.get("id")
            or f"pub_{int(_utc_now().timestamp() * 1000)}_{secrets.token_hex(4)}"
        )
        now_dt = _to_mysql_dt(post.get("publishedAt"))
        if await self.ensure_connected():
            assert self._pool is not None
            async with self._pool.acquire() as conn:
                async with conn.cursor() as cur:
                    acc_id = str(post.get("accountId") or "").strip()
                    if not acc_id:
                        return post
                    await cur.execute(
                        "SELECT id FROM instagram_accounts WHERE id = %s LIMIT 1",
                        (acc_id,),
                    )
                    if not await cur.fetchone():
                        return post

                    await cur.execute(
                        """
                        INSERT INTO published_posts (
                            id, owner_id, account_id, account_username, ig_media_id, creation_id,
                            media_type, media_url, carousel_urls_json, permalink, caption, hashtags,
                            storage_message_id, source, scheduled_post_id, like_count, comments_count, published_at
                        ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                        ON DUPLICATE KEY UPDATE
                            ig_media_id = VALUES(ig_media_id),
                            permalink = VALUES(permalink),
                            like_count = VALUES(like_count),
                            comments_count = VALUES(comments_count)
                        """,
                        (
                            post_id,
                            str(post.get("ownerId") or "default")[:128],
                            acc_id,
                            str(post.get("accountUsername") or "")[:64],
                            str(post.get("igMediaId") or "")[:128],
                            str(post.get("creationId") or "")[:128],
                            str(post.get("mediaType") or "IMAGE")[:20],
                            str(post.get("mediaUrl") or "")[:2000],
                            json.dumps(post.get("carouselUrls") or []),
                            str(post.get("permalink") or "")[:1024],
                            str(post.get("caption") or ""),
                            str(post.get("hashtags") or "")[:1000],
                            str(post.get("storageMessageId") or "")[:64],
                            str(post.get("source") or "immediate")[:20],
                            post.get("scheduledPostId") or None,
                            max(0, int(post.get("likeCount") or 0)),
                            max(0, int(post.get("commentsCount") or 0)),
                            now_dt,
                        ),
                    )
            return {**post, "id": post_id}

        async with self._fallback_lock:
            state = self._load_fallback_unlocked()
            items = state.setdefault("published_posts", [])
            saved = {**post, "id": post_id, "publishedAt": _dt_to_iso(now_dt)}
            items.insert(0, saved)
            state["published_posts"] = items[:300]
            self._save_fallback_unlocked(state)
            return saved

    async def list_published_posts(
        self, account_id: Optional[str] = None, limit: int = 100
    ) -> List[Dict[str, Any]]:
        safe_limit = max(1, min(300, limit))
        if await self.ensure_connected():
            assert self._pool is not None
            async with self._pool.acquire() as conn:
                async with conn.cursor() as cur:
                    if account_id:
                        await cur.execute(
                            """
                            SELECT * FROM published_posts
                            WHERE account_id = %s
                            ORDER BY published_at DESC
                            LIMIT %s
                            """,
                            (account_id, safe_limit),
                        )
                    else:
                        await cur.execute(
                            """
                            SELECT * FROM published_posts
                            ORDER BY published_at DESC
                            LIMIT %s
                            """,
                            (safe_limit,),
                        )
                    rows = await cur.fetchall()
            return [self._row_to_published_post(r) for r in rows]

        async with self._fallback_lock:
            state = self._load_fallback_unlocked()
            items = list(state.get("published_posts", []))
            if account_id:
                items = [p for p in items if p.get("accountId") == account_id]
            return items[:safe_limit]

    # ------------------------------------------------------------------------
    # Scheduled Feed Posts
    # ------------------------------------------------------------------------
    def _row_to_scheduled_post(self, row: Dict[str, Any]) -> Dict[str, Any]:
        return {
            "id": row["id"],
            "ownerId": row["owner_id"],
            "accountId": row["account_id"],
            "accountUsername": row["account_username"],
            "mediaType": row.get("media_type") or "IMAGE",
            "mediaUrl": row["media_url"],
            "carouselUrls": _parse_json_col(row.get("carousel_urls_json"), []),
            "storageMessageId": row["storage_message_id"],
            "caption": row["caption"],
            "hashtags": row["hashtags"],
            "brandTone": row["brand_tone"],
            "scheduledForUtc": _dt_to_iso(row["scheduled_for_utc"]),
            "localSlotLabel": row["local_slot_label"],
            "timezone": row["timezone"],
            "slotIndex": int(row["slot_index"] or 1),
            "postsPerDay": int(row["posts_per_day"] or 1),
            "status": row["status"],
            "publishedMediaId": row["published_media_id"],
            "errorMessage": row["error_message"],
            "retryCount": int(row["retry_count"] or 0),
            "publishedAt": _dt_to_iso(row.get("published_at")),
            "createdAt": _dt_to_iso(row.get("created_at")),
            "updatedAt": _dt_to_iso(row.get("updated_at")),
            # Joined from instagram_accounts when queried for worker execution
            "encryptedSession": row.get("account_encrypted_session", ""),
        }

    async def list_scheduled_posts(
        self, account_id: Optional[str] = None
    ) -> List[Dict[str, Any]]:
        if await self.ensure_connected():
            assert self._pool is not None
            async with self._pool.acquire() as conn:
                async with conn.cursor() as cur:
                    if account_id:
                        await cur.execute(
                            """
                            SELECT * FROM scheduled_posts
                            WHERE account_id = %s
                            ORDER BY scheduled_for_utc ASC
                            """,
                            (account_id,),
                        )
                    else:
                        await cur.execute(
                            "SELECT * FROM scheduled_posts ORDER BY scheduled_for_utc ASC"
                        )
                    rows = await cur.fetchall()
            return [self._row_to_scheduled_post(r) for r in rows]

        async with self._fallback_lock:
            state = self._load_fallback_unlocked()
            items = list(state.get("scheduled_posts", []))
            if account_id:
                items = [p for p in items if p.get("accountId") == account_id]
            items.sort(key=lambda p: str(p.get("scheduledForUtc") or ""))
            return items

    async def get_scheduled_post(self, post_id: str) -> Optional[Dict[str, Any]]:
        if await self.ensure_connected():
            assert self._pool is not None
            async with self._pool.acquire() as conn:
                async with conn.cursor() as cur:
                    await cur.execute(
                        """
                        SELECT sp.*, ia.encrypted_session AS account_encrypted_session
                        FROM scheduled_posts sp
                        LEFT JOIN instagram_accounts ia ON ia.id = sp.account_id
                        WHERE sp.id = %s
                        LIMIT 1
                        """,
                        (post_id,),
                    )
                    row = await cur.fetchone()
            return self._row_to_scheduled_post(row) if row else None

        async with self._fallback_lock:
            state = self._load_fallback_unlocked()
            return next(
                (p for p in state.get("scheduled_posts", []) if p.get("id") == post_id),
                None,
            )

    async def insert_scheduled_posts_batch(
        self, records: List[Dict[str, Any]]
    ) -> List[Dict[str, Any]]:
        if await self.ensure_connected():
            assert self._pool is not None
            async with self._pool.acquire() as conn:
                async with conn.cursor() as cur:
                    for r in records:
                        await cur.execute(
                            """
                            INSERT INTO scheduled_posts (
                                id, owner_id, account_id, account_username, media_type,
                                media_url, carousel_urls_json, storage_message_id, caption,
                                hashtags, brand_tone, scheduled_for_utc, local_slot_label,
                                timezone, slot_index, posts_per_day, status,
                                published_media_id, error_message, retry_count
                            ) VALUES (
                                %s, %s, %s, %s, %s,
                                %s, %s, %s, %s,
                                %s, %s, %s, %s,
                                %s, %s, %s, %s,
                                %s, %s, %s
                            )
                            """,
                            (
                                r["id"],
                                str(r.get("ownerId") or "default")[:128],
                                r["accountId"],
                                str(r.get("accountUsername") or "")[:64],
                                str(r.get("mediaType") or "IMAGE")[:16],
                                str(r["mediaUrl"])[:2000],
                                json.dumps(r.get("carouselUrls") or []),
                                str(r.get("storageMessageId") or "")[:64],
                                str(r.get("caption") or ""),
                                str(r.get("hashtags") or "")[:1000],
                                str(r.get("brandTone") or "")[:256],
                                _to_mysql_dt(r["scheduledForUtc"]),
                                str(r.get("localSlotLabel") or "")[:128],
                                str(r.get("timezone") or "UTC")[:64],
                                max(1, min(10, int(r.get("slotIndex") or 1))),
                                max(1, min(10, int(r.get("postsPerDay") or 1))),
                                "scheduled",
                                "",
                                "",
                                0,
                            ),
                        )
            return records

        async with self._fallback_lock:
            state = self._load_fallback_unlocked()
            state.setdefault("scheduled_posts", []).extend(records)
            self._save_fallback_unlocked(state)
            return records

    async def update_scheduled_post(
        self, post_id: str, fields: Dict[str, Any]
    ) -> Optional[Dict[str, Any]]:
        if await self.ensure_connected():
            assert self._pool is not None
            col_map = {
                "caption": ("caption", lambda v: str(v)[:2200]),
                "hashtags": ("hashtags", lambda v: str(v)[:1000]),
                "brandTone": ("brand_tone", lambda v: str(v)[:256]),
                "scheduledForUtc": ("scheduled_for_utc", _to_mysql_dt),
                "localSlotLabel": ("local_slot_label", lambda v: str(v)[:128]),
                "timezone": ("timezone", lambda v: str(v)[:64]),
                "slotIndex": ("slot_index", lambda v: max(1, min(10, int(v)))),
                "status": ("status", lambda v: str(v)),
                "publishedMediaId": ("published_media_id", lambda v: str(v)[:128]),
                "errorMessage": ("error_message", lambda v: str(v)[:512]),
                "retryCount": ("retry_count", lambda v: max(0, int(v))),
                "publishedAt": ("published_at", lambda v: _to_mysql_dt(v) if v else None),
            }
            sets: List[str] = []
            vals: List[Any] = []
            for key, value in fields.items():
                if key in col_map:
                    col_name, transform = col_map[key]
                    sets.append(f"{col_name} = %s")
                    vals.append(transform(value))
            if sets:
                vals.append(post_id)
                async with self._pool.acquire() as conn:
                    async with conn.cursor() as cur:
                        await cur.execute(
                            f"UPDATE scheduled_posts SET {', '.join(sets)} WHERE id = %s",
                            tuple(vals),
                        )
            return await self.get_scheduled_post(post_id)

        async with self._fallback_lock:
            state = self._load_fallback_unlocked()
            target = next(
                (p for p in state.get("scheduled_posts", []) if p.get("id") == post_id),
                None,
            )
            if not target:
                return None
            target.update(fields)
            target["updatedAt"] = _utc_now().isoformat()
            self._save_fallback_unlocked(state)
            return target

    async def bulk_update_scheduled_posts(
        self, action: str, account_id: Optional[str] = None
    ) -> None:
        if await self.ensure_connected():
            assert self._pool is not None
            async with self._pool.acquire() as conn:
                async with conn.cursor() as cur:
                    if action == "pause_all":
                        if account_id:
                            await cur.execute(
                                "UPDATE scheduled_posts SET status = 'paused' WHERE account_id = %s AND status = 'scheduled'",
                                (account_id,),
                            )
                        else:
                            await cur.execute(
                                "UPDATE scheduled_posts SET status = 'paused' WHERE status = 'scheduled'"
                            )
                    elif action == "resume_all":
                        if account_id:
                            await cur.execute(
                                "UPDATE scheduled_posts SET status = 'scheduled', error_message = '' WHERE account_id = %s AND status = 'paused'",
                                (account_id,),
                            )
                        else:
                            await cur.execute(
                                "UPDATE scheduled_posts SET status = 'scheduled', error_message = '' WHERE status = 'paused'"
                            )
                    elif action == "clear_published":
                        if account_id:
                            await cur.execute(
                                "DELETE FROM scheduled_posts WHERE account_id = %s AND status = 'published'",
                                (account_id,),
                            )
                        else:
                            await cur.execute(
                                "DELETE FROM scheduled_posts WHERE status = 'published'"
                            )
            return

        async with self._fallback_lock:
            state = self._load_fallback_unlocked()
            posts = state.get("scheduled_posts", [])
            now_iso = _utc_now().isoformat()
            if action == "pause_all":
                for p in posts:
                    if (not account_id or p.get("accountId") == account_id) and p.get("status") == "scheduled":
                        p["status"] = "paused"
                        p["updatedAt"] = now_iso
            elif action == "resume_all":
                for p in posts:
                    if (not account_id or p.get("accountId") == account_id) and p.get("status") == "paused":
                        p["status"] = "scheduled"
                        p["errorMessage"] = ""
                        p["updatedAt"] = now_iso
            elif action == "clear_published":
                state["scheduled_posts"] = [
                    p
                    for p in posts
                    if not (
                        (not account_id or p.get("accountId") == account_id)
                        and p.get("status") == "published"
                    )
                ]
            self._save_fallback_unlocked(state)

    async def delete_scheduled_post(self, post_id: str) -> None:
        if await self.ensure_connected():
            assert self._pool is not None
            async with self._pool.acquire() as conn:
                async with conn.cursor() as cur:
                    await cur.execute(
                        "DELETE FROM scheduled_posts WHERE id = %s",
                        (post_id,),
                    )
            return

        async with self._fallback_lock:
            state = self._load_fallback_unlocked()
            state["scheduled_posts"] = [
                p for p in state.get("scheduled_posts", []) if p.get("id") != post_id
            ]
            self._save_fallback_unlocked(state)

    async def get_due_scheduled_posts(self, now_utc: datetime) -> List[Dict[str, Any]]:
        now_naive = now_utc.astimezone(timezone.utc).replace(tzinfo=None)
        if await self.ensure_connected():
            assert self._pool is not None
            async with self._pool.acquire() as conn:
                async with conn.cursor() as cur:
                    await cur.execute(
                        """
                        SELECT sp.*, ia.encrypted_session AS account_encrypted_session
                        FROM scheduled_posts sp
                        LEFT JOIN instagram_accounts ia ON ia.id = sp.account_id
                        WHERE sp.status = 'scheduled' AND sp.scheduled_for_utc <= %s
                        ORDER BY sp.scheduled_for_utc ASC
                        """,
                        (now_naive,),
                    )
                    rows = await cur.fetchall()
            return [self._row_to_scheduled_post(r) for r in rows]

        async with self._fallback_lock:
            state = self._load_fallback_unlocked()
            due: List[Dict[str, Any]] = []
            for p in state.get("scheduled_posts", []):
                if p.get("status") != "scheduled":
                    continue
                dt = _to_mysql_dt(p.get("scheduledForUtc"))
                if dt <= now_naive:
                    due.append(p)
            due.sort(key=lambda item: str(item.get("scheduledForUtc") or ""))
            return due

    async def count_recent_published_posts(self, account_id: str, hours: int = 24) -> int:
        cutoff = (_utc_now() - timedelta(hours=hours)).replace(tzinfo=None)
        if await self.ensure_connected():
            assert self._pool is not None
            async with self._pool.acquire() as conn:
                async with conn.cursor() as cur:
                    await cur.execute(
                        """
                        SELECT COUNT(*) AS cnt FROM scheduled_posts
                        WHERE account_id = %s AND status = 'published' AND published_at >= %s
                        """,
                        (account_id, cutoff),
                    )
                    row = await cur.fetchone()
            return int((row or {}).get("cnt") or 0)

        async with self._fallback_lock:
            state = self._load_fallback_unlocked()
            count = 0
            for item in state.get("scheduled_posts", []):
                if item.get("accountId") == account_id and item.get("status") == "published":
                    p_dt = _to_mysql_dt(item.get("publishedAt"))
                    if p_dt >= cutoff:
                        count += 1
            return count

    # ------------------------------------------------------------------------
    # Async Account Task Queue
    # ------------------------------------------------------------------------
    def _row_to_task(self, row: Dict[str, Any]) -> Dict[str, Any]:
        return {
            "id": row["id"],
            "ownerId": row["owner_id"],
            "accountId": row["account_id"],
            "accountUsername": row["account_username"],
            "operationType": row["operation_type"],
            "targetHandle": row["target_handle"],
            "status": row["status"],
            "progress": int(row["progress"] or 0),
            "retryCount": int(row["retry_count"] or 0),
            "maxRetries": int(row["max_retries"] or 3),
            "errorMessage": row["error_message"],
            "createdAt": _dt_to_iso(row.get("created_at")),
            "updatedAt": _dt_to_iso(row.get("updated_at")),
        }

    async def list_tasks(self, owner_id: Optional[str] = None) -> List[Dict[str, Any]]:
        if await self.ensure_connected():
            assert self._pool is not None
            async with self._pool.acquire() as conn:
                async with conn.cursor() as cur:
                    if owner_id and owner_id != "all":
                        await cur.execute(
                            """
                            SELECT * FROM account_tasks
                            WHERE owner_id IN (%s, 'default', 'local_preview')
                            ORDER BY created_at DESC LIMIT 200
                            """,
                            (owner_id,),
                        )
                    else:
                        await cur.execute(
                            "SELECT * FROM account_tasks ORDER BY created_at DESC LIMIT 200"
                        )
                    rows = await cur.fetchall()
            return [self._row_to_task(r) for r in rows]

        async with self._fallback_lock:
            state = self._load_fallback_unlocked()
            return list(state.get("tasks", []))[:200]

    async def create_task(self, task: Dict[str, Any]) -> Dict[str, Any]:
        task_id = str(
            task.get("id")
            or f"task_{int(_utc_now().timestamp() * 1000)}_{secrets.token_hex(3)}"
        )
        now_iso = _utc_now().isoformat()
        if await self.ensure_connected():
            assert self._pool is not None
            async with self._pool.acquire() as conn:
                async with conn.cursor() as cur:
                    await cur.execute(
                        """
                        INSERT INTO account_tasks (
                            id, owner_id, account_id, account_username, operation_type,
                            target_handle, status, progress, retry_count, max_retries, error_message
                        ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                        """,
                        (
                            task_id,
                            str(task.get("ownerId") or "default")[:128],
                            task["accountId"],
                            str(task.get("accountUsername") or "")[:64],
                            task["operationType"],
                            str(task.get("targetHandle") or "")[:256],
                            task.get("status") or "queued",
                            max(0, min(100, int(task.get("progress") or 0))),
                            max(0, int(task.get("retryCount") or 0)),
                            max(1, int(task.get("maxRetries") or 3)),
                            str(task.get("errorMessage") or "")[:512],
                        ),
                    )
                    await cur.execute(
                        "SELECT * FROM account_tasks WHERE id = %s LIMIT 1",
                        (task_id,),
                    )
                    row = await cur.fetchone()
            return self._row_to_task(row) if row else {**task, "id": task_id}

        async with self._fallback_lock:
            state = self._load_fallback_unlocked()
            saved = {**task, "id": task_id, "createdAt": now_iso, "updatedAt": now_iso}
            state.setdefault("tasks", []).insert(0, saved)
            state["tasks"] = state["tasks"][:200]
            self._save_fallback_unlocked(state)
            return saved

    async def update_task(self, task_id: str, fields: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        if await self.ensure_connected():
            assert self._pool is not None
            col_map = {
                "status": ("status", lambda v: str(v)),
                "progress": ("progress", lambda v: max(0, min(100, int(v)))),
                "retryCount": ("retry_count", lambda v: max(0, int(v))),
                "errorMessage": ("error_message", lambda v: str(v)[:512]),
            }
            sets: List[str] = []
            vals: List[Any] = []
            for k, v in fields.items():
                if k in col_map:
                    c, fn = col_map[k]
                    sets.append(f"{c} = %s")
                    vals.append(fn(v))
            if sets:
                vals.append(task_id)
                async with self._pool.acquire() as conn:
                    async with conn.cursor() as cur:
                        await cur.execute(
                            f"UPDATE account_tasks SET {', '.join(sets)} WHERE id = %s",
                            tuple(vals),
                        )
                        await cur.execute(
                            "SELECT * FROM account_tasks WHERE id = %s LIMIT 1",
                            (task_id,),
                        )
                        row = await cur.fetchone()
                return self._row_to_task(row) if row else None
            return None

        async with self._fallback_lock:
            state = self._load_fallback_unlocked()
            target = next(
                (t for t in state.get("tasks", []) if t.get("id") == task_id),
                None,
            )
            if not target:
                return None
            target.update(fields)
            target["updatedAt"] = _utc_now().isoformat()
            self._save_fallback_unlocked(state)
            return target

    async def delete_task(self, task_id: str) -> None:
        if await self.ensure_connected():
            assert self._pool is not None
            async with self._pool.acquire() as conn:
                async with conn.cursor() as cur:
                    await cur.execute(
                        "DELETE FROM account_tasks WHERE id = %s", (task_id,)
                    )
            return

        async with self._fallback_lock:
            state = self._load_fallback_unlocked()
            state["tasks"] = [
                t for t in state.get("tasks", []) if t.get("id") != task_id
            ]
            self._save_fallback_unlocked(state)

    # ------------------------------------------------------------------------
    # Keyword Automation Rules & Webhook Events
    # ------------------------------------------------------------------------
    def _row_to_rule(self, row: Dict[str, Any]) -> Dict[str, Any]:
        return {
            "id": row["id"],
            "ownerId": row.get("owner_id") or "default",
            "accountId": row["account_id"],
            "accountUsername": row["account_username"],
            "name": row["name"],
            "triggerType": row["trigger_type"],
            "keywords": _parse_json_col(row.get("keywords_json"), []),
            "actionType": row["action_type"],
            "replyTemplate": row["reply_template"],
            "enabled": bool(row["enabled"]),
            "triggeredCount": int(row["triggered_count"] or 0),
            "lastTriggeredAt": _dt_to_iso(row.get("last_triggered_at")),
        }

    async def list_automation_rules(self) -> List[Dict[str, Any]]:
        if await self.ensure_connected():
            assert self._pool is not None
            async with self._pool.acquire() as conn:
                async with conn.cursor() as cur:
                    await cur.execute(
                        "SELECT * FROM meta_automation_rules ORDER BY created_at DESC"
                    )
                    rows = await cur.fetchall()
            return [self._row_to_rule(r) for r in rows]

        async with self._fallback_lock:
            state = self._load_fallback_unlocked()
            return list(state.get("automation_rules", []))

    async def create_automation_rule(self, rule: Dict[str, Any]) -> Dict[str, Any]:
        if await self.ensure_connected():
            assert self._pool is not None
            async with self._pool.acquire() as conn:
                async with conn.cursor() as cur:
                    await cur.execute(
                        """
                        INSERT INTO meta_automation_rules (
                            id, owner_id, account_id, account_username, name,
                            trigger_type, keywords_json, action_type, reply_template,
                            enabled, triggered_count
                        ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                        """,
                        (
                            rule["id"],
                            str(rule.get("ownerId") or "default")[:128],
                            str(rule["accountId"])[:128],
                            str(rule["accountUsername"])[:64],
                            str(rule["name"])[:120],
                            rule["triggerType"],
                            json.dumps(rule.get("keywords", [])),
                            rule["actionType"],
                            str(rule["replyTemplate"])[:1000],
                            bool(rule.get("enabled", True)),
                            int(rule.get("triggeredCount") or 0),
                        ),
                    )
            return rule

        async with self._fallback_lock:
            state = self._load_fallback_unlocked()
            state.setdefault("automation_rules", []).insert(0, rule)
            self._save_fallback_unlocked(state)
            return rule

    async def delete_automation_rule(self, rule_id: str) -> None:
        if await self.ensure_connected():
            assert self._pool is not None
            async with self._pool.acquire() as conn:
                async with conn.cursor() as cur:
                    await cur.execute(
                        "DELETE FROM meta_automation_rules WHERE id = %s",
                        (rule_id,),
                    )
            return

        async with self._fallback_lock:
            state = self._load_fallback_unlocked()
            state["automation_rules"] = [
                r for r in state.get("automation_rules", []) if r.get("id") != rule_id
            ]
            self._save_fallback_unlocked(state)

    async def increment_automation_rule_trigger(self, rule_id: str) -> None:
        if await self.ensure_connected():
            assert self._pool is not None
            async with self._pool.acquire() as conn:
                async with conn.cursor() as cur:
                    await cur.execute(
                        """
                        UPDATE meta_automation_rules
                        SET triggered_count = triggered_count + 1,
                            last_triggered_at = CURRENT_TIMESTAMP(3)
                        WHERE id = %s
                        """,
                        (rule_id,),
                    )
            return

        async with self._fallback_lock:
            state = self._load_fallback_unlocked()
            for r in state.get("automation_rules", []):
                if r.get("id") == rule_id:
                    r["triggeredCount"] = int(r.get("triggeredCount") or 0) + 1
                    r["lastTriggeredAt"] = _utc_now().isoformat()
                    break
            self._save_fallback_unlocked(state)

    def _row_to_webhook_event(self, row: Dict[str, Any]) -> Dict[str, Any]:
        return {
            "id": row["id"],
            "receivedAt": _dt_to_iso(row["received_at"]),
            "objectType": row["object_type"],
            "igAccountId": row["ig_account_id"],
            "field": row["field_name"],
            "senderUsername": row["sender_username"],
            "senderId": row["sender_id"],
            "textPreview": row.get("text_preview") or "",
            "commentId": row["comment_id"],
            "mediaId": row["media_id"],
            "automationActionTaken": row["automation_action_taken"],
            "rawPayload": _parse_json_col(row.get("raw_payload_json"), {}),
        }

    async def list_webhook_events(self, limit: int = 100) -> List[Dict[str, Any]]:
        safe_limit = max(1, min(200, limit))
        if await self.ensure_connected():
            assert self._pool is not None
            async with self._pool.acquire() as conn:
                async with conn.cursor() as cur:
                    await cur.execute(
                        "SELECT * FROM webhook_events ORDER BY received_at DESC LIMIT %s",
                        (safe_limit,),
                    )
                    rows = await cur.fetchall()
            return [self._row_to_webhook_event(r) for r in rows]

        async with self._fallback_lock:
            state = self._load_fallback_unlocked()
            return list(state.get("webhook_events", []))[:safe_limit]

    async def insert_webhook_event(self, record: Dict[str, Any]) -> Dict[str, Any]:
        if await self.ensure_connected():
            assert self._pool is not None
            async with self._pool.acquire() as conn:
                async with conn.cursor() as cur:
                    await cur.execute(
                        """
                        INSERT INTO webhook_events (
                            id, received_at, object_type, ig_account_id, field_name,
                            sender_username, sender_id, text_preview, comment_id, media_id,
                            automation_action_taken, raw_payload_json
                        ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                        """,
                        (
                            record["id"],
                            _to_mysql_dt(record.get("receivedAt")),
                            str(record.get("objectType") or "instagram")[:64],
                            str(record.get("igAccountId") or "")[:128],
                            str(record.get("field") or "comments")[:64],
                            str(record.get("senderUsername") or "")[:128],
                            str(record.get("senderId") or "")[:128],
                            str(record.get("textPreview") or ""),
                            str(record.get("commentId") or "")[:128],
                            str(record.get("mediaId") or "")[:128],
                            str(record.get("automationActionTaken") or "")[:512],
                            json.dumps(record.get("rawPayload") or {}),
                        ),
                    )
            return record

        async with self._fallback_lock:
            state = self._load_fallback_unlocked()
            events = state.setdefault("webhook_events", [])
            events.insert(0, record)
            state["webhook_events"] = events[:200]
            self._save_fallback_unlocked(state)
            return record

    # ------------------------------------------------------------------------
    # Activity Logs
    # ------------------------------------------------------------------------
    def _row_to_log(self, row: Dict[str, Any]) -> Dict[str, Any]:
        return {
            "id": row["id"],
            "ownerId": row["owner_id"],
            "accountId": row["account_id"],
            "accountUsername": row["account_username"],
            "category": row["category"],
            "severity": row["severity"],
            "message": row["message"],
            "metadata": row["metadata"],
            "createdAt": _dt_to_iso(row.get("created_at")),
        }

    async def list_activity_logs(
        self, owner_id: Optional[str] = None, limit: int = 150
    ) -> List[Dict[str, Any]]:
        safe_limit = max(1, min(300, limit))
        if await self.ensure_connected():
            assert self._pool is not None
            async with self._pool.acquire() as conn:
                async with conn.cursor() as cur:
                    if owner_id and owner_id != "all":
                        await cur.execute(
                            """
                            SELECT * FROM activity_logs
                            WHERE owner_id IN (%s, 'default', 'local_preview')
                            ORDER BY created_at DESC LIMIT %s
                            """,
                            (owner_id, safe_limit),
                        )
                    else:
                        await cur.execute(
                            "SELECT * FROM activity_logs ORDER BY created_at DESC LIMIT %s",
                            (safe_limit,),
                        )
                    rows = await cur.fetchall()
            return [self._row_to_log(r) for r in rows]

        async with self._fallback_lock:
            state = self._load_fallback_unlocked()
            return list(state.get("activity_logs", []))[:safe_limit]

    async def insert_activity_log(self, entry: Dict[str, Any]) -> Dict[str, Any]:
        log_id = str(
            entry.get("id")
            or f"log_{int(_utc_now().timestamp() * 1000)}_{secrets.token_hex(3)}"
        )
        now_iso = _utc_now().isoformat()
        if await self.ensure_connected():
            assert self._pool is not None
            async with self._pool.acquire() as conn:
                async with conn.cursor() as cur:
                    await cur.execute(
                        """
                        INSERT INTO activity_logs (
                            id, owner_id, account_id, account_username,
                            category, severity, message, metadata
                        ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
                        """,
                        (
                            log_id,
                            str(entry.get("ownerId") or "default")[:128],
                            str(entry.get("accountId") or "system")[:128],
                            str(entry.get("accountUsername") or "system")[:64],
                            str(entry.get("category") or "meta_oauth"),
                            str(entry.get("severity") or "info"),
                            str(entry.get("message") or "")[:512],
                            str(entry.get("metadata") or "")[:512],
                        ),
                    )
            return {**entry, "id": log_id, "createdAt": now_iso}

        async with self._fallback_lock:
            state = self._load_fallback_unlocked()
            saved = {**entry, "id": log_id, "createdAt": now_iso}
            logs = state.setdefault("activity_logs", [])
            logs.insert(0, saved)
            state["activity_logs"] = logs[:200]
            self._save_fallback_unlocked(state)
            return saved

    async def clear_activity_logs(self, owner_id: Optional[str] = None) -> None:
        if await self.ensure_connected():
            assert self._pool is not None
            async with self._pool.acquire() as conn:
                async with conn.cursor() as cur:
                    if owner_id and owner_id != "all":
                        await cur.execute(
                            "DELETE FROM activity_logs WHERE owner_id IN (%s, 'default', 'local_preview')",
                            (owner_id,),
                        )
                    else:
                        await cur.execute("DELETE FROM activity_logs")
            return

        async with self._fallback_lock:
            state = self._load_fallback_unlocked()
            state["activity_logs"] = []
            self._save_fallback_unlocked(state)
