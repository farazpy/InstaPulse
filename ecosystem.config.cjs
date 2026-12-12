module.exports = {
  apps: [
    {
      name: 'instapulse-python',
      script: 'backend/main.py',
      interpreter: 'python3',
      autorestart: true,
      max_memory_restart: '800M',
      env: {
        SESSION_VAULT_KEY:
          process.env.SESSION_VAULT_KEY || 'instapulse-production-vault-key-2026',
        APP_URL: process.env.APP_URL || 'http://localhost:3000',
        MYSQL_HOST: process.env.MYSQL_HOST || '',
        MYSQL_PORT: process.env.MYSQL_PORT || '3306',
        MYSQL_DATABASE: process.env.MYSQL_DATABASE || '',
        MYSQL_USER: process.env.MYSQL_USER || '',
        MYSQL_PASSWORD: process.env.MYSQL_PASSWORD || '',
        MYSQL_SSL: process.env.MYSQL_SSL || 'false',
      },
    },
    {
      name: 'instapulse-web',
      script: 'node_modules/.bin/tsx',
      args: 'server.ts',
      autorestart: true,
      max_memory_restart: '1G',
      env: {
        NODE_ENV: 'production',
        PORT: process.env.PORT || 3003,
        SESSION_VAULT_KEY:
          process.env.SESSION_VAULT_KEY || 'instapulse-production-vault-key-2026',
        APP_URL: process.env.APP_URL || 'http://localhost:3003',
        TELECLOUD_UPLOAD_URL:
          process.env.TELECLOUD_UPLOAD_URL || 'https://s3.htknetwork.in/api/v1/upload',
        TELECLOUD_API_KEY: process.env.TELECLOUD_API_KEY || '',
        TELECLOUD_WORKSPACE_ID: process.env.TELECLOUD_WORKSPACE_ID || '42',
        GENAI_API_URL:
          process.env.GENAI_API_URL || 'https://genai.htknetwork.in/v1/chat/completions',
        GENAI_API_KEY: process.env.GENAI_API_KEY || '',
        GENAI_MODEL: process.env.GENAI_MODEL || 'auto:fast',
      },
    },
  ],
};
