# phayuk.com

Personal portfolio. The public site is a static [Astro](https://astro.build) build that nginx serves. A local admin dashboard edits the content.

```
content/            ← all site data (JSON). Edited by the admin, committed to git.
frontend/           ← Astro site (pages, components, styles)
  public/           ← images and files served as-is (uploads land in public/uploads/)
backend/            ← local admin server (Express) + dashboard UI in backend/admin/
deploy/nginx.conf   ← example nginx config
start.sh            ← one command to run everything
```

## Run locally

```bash
./start.sh            # site → http://localhost:4321, admin → http://localhost:4000
```

Edit content in the admin and click **Save**. The JSON in `content/` and any uploaded files are written straight into the repo. The dev site reloads by itself.

Uploaded photos are resized to at most 1600px, converted to WebP, stripped of EXIF/GPS metadata, and get a 640px `.thumb.webp` that cards and phones load instead. If you ever drop PNG/JPEG files into `frontend/public` by hand, run `npm run optimize-images` to convert them and update the content files.

Project entries support:
- **Text**: title, subtitle, overview (blank line = new paragraph), tags.
- **Photos**: cover image plus a build log of photo + text stages (bulk upload supported).
- **Links**: each link can show as a button, an embedded frame (YouTube, Vimeo, Drive and Figma links are converted automatically) or both. Each build-log stage can also have its own button or embed.

## Videos (Cloudflare R2)

Videos uploaded in the admin are compressed on your machine with ffmpeg (max 1280px, 30fps, fast-start MP4 plus a poster frame) and stored in a Cloudflare R2 bucket. Only the public link is saved in `content/`, so videos never go into git or onto the VPS. The deployed site plays them straight from Cloudflare.

- **Photo slots** (build-log photo, gallery, covers): a video becomes a silent loop that plays only while on screen.
- **Embed fields** (build-log "Video with sound", project links shown as embed): "Upload video (with sound)" keeps audio and shows player controls.
- You can also paste any public `.mp4` link into those fields.

One-time setup:

1. Cloudflare dashboard → **R2** → create a bucket (e.g. `phayuk-media`).
2. Bucket → **Settings → Custom Domains** → connect `media.phayuk.com`. Don't use the r2.dev link for the live site, it is rate-limited.
3. **R2 → Manage API tokens** → create a token with **Object Read & Write**, limited to that bucket. Copy the Access Key ID and Secret.
4. `cp .env.example .env` and fill in the account ID, keys, bucket name and `R2_PUBLIC_URL=https://media.phayuk.com`.
5. Make sure ffmpeg is installed (`sudo apt install ffmpeg`), then restart `./start.sh`.

## Deploy (on the VPS)

Needs nginx, git and Node.js 22.23+ on the server. Other nginx sites are not touched.

```bash
# Install Node (skip if `node -v` already shows 22.23+)
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - && sudo apt install -y nodejs

git clone git@github.com:aYukine/Phayuk.git ~/phayuk && cd ~/phayuk
./deploy/install.sh          # build, publish to /var/www/phayuk, add the nginx site
./deploy/install.sh --ssl    # HTTPS (needs: sudo apt install -y certbot python3-certbot-nginx)
```

Update after pushing changes:

```bash
cd ~/phayuk && git pull && ./deploy/install.sh
```

Each run publishes a new release under `/var/www/phayuk/releases/` and points `current` at it. The last five are kept. To roll back, point `current` at an older release and reload nginx.

## Config

| Env var | Default | Purpose |
| --- | --- | --- |
| `ADMIN_PORT` | `4000` | Admin dashboard port |
| `ADMIN_HOST` | `127.0.0.1` | Admin bind address |
| `FRONTEND_URL` | `http://localhost:4321` | Where "View on site" links point |
