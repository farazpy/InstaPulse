# InstaPulse Production VPS Deployment Guide

Deploy InstaPulse (React + Express + Python FastAPI + Official Meta Instagram Graph API & Dual OAuth 2.0) to any Ubuntu/Debian VPS using SSH, PM2, and Nginx with SSL.

---

## 1. Connect to your VPS via SSH
```bash
ssh root@YOUR_SERVER_IP
```

---

## 2. Install System Dependencies (Node.js 20, Python 3, Nginx, Certbot)
```bash
# Update packages
sudo apt update && sudo apt upgrade -y

# Install build tools, git, python, nginx, curl
sudo apt install -y curl git build-essential python3 python3-pip python3-venv nginx certbot python3-certbot-nginx

# Install Node.js 20.x LTS
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt install -y nodejs

# Install PM2 process manager globally
sudo npm install -g pm2
```

---

## 3. Clone Repository & Install Dependencies
```bash
# Clone to /var/www/instapulse
sudo mkdir -p /var/www
cd /var/www
sudo git clone https://github.com/farazpy/InstaPulse.git
cd InstaPulse

# Install Python requirements
sudo pip3 install --break-system-packages -r backend/requirements.txt

# Install Node.js dependencies
npm install

# Build production frontend
npm run build
```

---

## 4. Environment Configuration
Create your production `.env` file:
```bash
nano .env
```
Paste the following (customize domain, Meta credentials, and secret keys):
```ini
NODE_ENV=production
PORT=3003
SESSION_VAULT_KEY=generate_a_random_32_character_secret_here
APP_URL=https://your-domain.com

# Official Meta OAuth (Instagram Login + optional separate Facebook Login App)
META_APP_ID=your_instagram_app_id
META_APP_SECRET=your_instagram_app_secret
META_FB_APP_ID=your_facebook_app_id
META_FB_APP_SECRET=your_facebook_app_secret
META_WEBHOOK_VERIFY_TOKEN=instapulse_meta_verify_2026

# TeleCloud Storage API & GenAI Captions
TELECLOUD_UPLOAD_URL=https://s3.htknetwork.in/api/v1/upload
TELECLOUD_API_KEY=your_telecloud_api_key
TELECLOUD_WORKSPACE_ID=42
GENAI_API_URL=https://genai.htknetwork.in/v1/chat/completions
GENAI_API_KEY=your_genai_api_key
GENAI_MODEL=auto:fast

# MySQL 8.0+ Database (stores accounts, encrypted OAuth tokens, posts, tasks, rules & logs)
MYSQL_HOST=your_mysql_host
MYSQL_PORT=3306
MYSQL_DATABASE=your_mysql_dbname
MYSQL_USER=your_mysql_username
MYSQL_PASSWORD=your_mysql_password
MYSQL_SSL=false
```

---

## 5. Launch Application with PM2
```bash
# Start both Python FastAPI backend and Node web server
pm2 start ecosystem.config.cjs

# Save PM2 state so it restarts automatically on server reboot
pm2 save
pm2 startup
```

Verify status and logs:
```bash
pm2 status
pm2 logs
```

---

## 6. Configure Nginx Reverse Proxy
Create an Nginx configuration file:
```bash
sudo nano /etc/nginx/sites-available/instapulse
```

Paste:
```nginx
server {
    server_name your-domain.com;

    client_max_body_size 50M;

    location / {
        proxy_pass http://127.0.0.1:3003;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection 'upgrade';
        proxy_set_header Host $host;
        proxy_cache_bypass $http_upgrade;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

Enable the site and test configuration:
```bash
sudo ln -s /etc/nginx/sites-available/instapulse /etc/nginx/sites-enabled/
sudo nginx -t
sudo systemctl reload nginx
```

---

## 7. Enable Free SSL Certificate (HTTPS)
```bash
sudo certbot --nginx -d your-domain.com
```
Follow the prompts. Certbot will automatically configure HTTPS redirect and renewal cron.

---

## 8. Update Meta Developer App Settings
Once your domain has HTTPS:
1. Go to your **Meta App Dashboard** (`developers.facebook.com/apps`).
2. Under **Instagram API with Instagram Login**:
   - Add OAuth Redirect URI: `https://your-domain.com/auth/instagram/callback`
3. Under **Facebook Login for Business** (if using Facebook Page-linked Instagram accounts):
   - Add Valid OAuth Redirect URI: `https://your-domain.com/auth/facebook/callback`
4. Under **Webhooks**:
   - Callback URL: `https://your-domain.com/api/webhooks/instagram`
   - Verify Token: `instapulse_meta_verify_2026`
5. In InstaPulse UI (**OAuth & Webhooks Setup**):
   - Set **Instagram Login Redirect URI** to `https://your-domain.com/auth/instagram/callback`
   - Set **Facebook Login Redirect URI** to `https://your-domain.com/auth/facebook/callback`
   - Set **Webhook URL** to `https://your-domain.com/api/webhooks/instagram`
