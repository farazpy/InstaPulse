module.exports = {
  apps: [
    {
      name: 'instapulse-python',
      script: 'backend/main.py',
      interpreter: 'python3',
      autorestart: true,
      max_memory_restart: '800M',
      env: {
        AIOGRAPI_PORT: 8765,
        SESSION_VAULT_KEY: process.env.SESSION_VAULT_KEY || 'instapulse-production-vault-key-2026',
        APP_URL: process.env.APP_URL || 'http://localhost:3000',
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
        AIOGRAPI_PORT: process.env.AIOGRAPI_PORT || 8765,
        SESSION_VAULT_KEY: process.env.SESSION_VAULT_KEY || 'instapulse-production-vault-key-2026',
        APP_URL: process.env.APP_URL || 'http://localhost:3003',
      },
    },
  ],
};
