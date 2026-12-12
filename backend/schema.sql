-- ============================================================================
-- InstaPulse MySQL 8.0+ Production Schema (utf8mb4_unicode_ci · InnoDB)
-- Stores Official Meta OAuth 2.0 configurations, connected Instagram accounts,
-- AES-256-GCM encrypted OAuth tokens & refresh history, scheduled feed posts,
-- published media archive, async task queues, keyword automation rules,
-- verified Meta webhook deliveries, and workspace activity logs.
--
-- Target your database before running manually, e.g.:
--   USE your_database_name;
--   SOURCE backend/schema.sql;
-- (Note: InstaPulse also creates all tables automatically on startup.)
-- ============================================================================

CREATE TABLE IF NOT EXISTS meta_oauth_configs (
    id VARCHAR(64) PRIMARY KEY,
    ig_app_id VARCHAR(128) NOT NULL DEFAULT '',
    ig_app_secret_encrypted TEXT NOT NULL COMMENT 'AES-256-GCM encrypted Instagram App Secret',
    fb_app_id VARCHAR(128) NOT NULL DEFAULT '',
    fb_app_secret_encrypted TEXT NOT NULL COMMENT 'AES-256-GCM encrypted Facebook App Secret',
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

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
    encrypted_session MEDIUMTEXT NOT NULL COMMENT 'AES-256-GCM sealed JSON envelope for Official Meta OAuth 2.0 session',
    session_valid_until DATETIME(3) NOT NULL,
    concurrency_limit TINYINT UNSIGNED NOT NULL DEFAULT 4,
    rate_limit_remaining SMALLINT UNSIGNED NOT NULL DEFAULT 200,
    last_sync_at DATETIME(3) NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    UNIQUE KEY uq_owner_username (owner_id, username),
    INDEX idx_owner_status (owner_id, status),
    INDEX idx_ig_user_id (ig_user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS oauth_tokens (
    id VARCHAR(128) PRIMARY KEY,
    account_id VARCHAR(128) NOT NULL,
    owner_id VARCHAR(128) NOT NULL DEFAULT 'default',
    ig_user_id VARCHAR(128) NOT NULL DEFAULT '',
    fb_page_id VARCHAR(128) NOT NULL DEFAULT '',
    oauth_flow ENUM('instagram_login', 'facebook_login') NOT NULL DEFAULT 'instagram_login',
    token_type VARCHAR(32) NOT NULL DEFAULT 'long_lived',
    token_fingerprint CHAR(64) NOT NULL DEFAULT '' COMMENT 'SHA-256 digest of access_token for audit without plaintext exposure',
    encrypted_access_token TEXT NOT NULL COMMENT 'AES-256-GCM encrypted Meta OAuth access_token',
    encrypted_session_envelope MEDIUMTEXT NOT NULL COMMENT 'AES-256-GCM sealed complete token payload',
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
