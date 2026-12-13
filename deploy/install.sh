#!/usr/bin/env bash
# Run this ON THE VPS, inside the cloned repo.
#
#   ./deploy/install.sh          build the site, publish it, install the nginx site if needed
#   ./deploy/install.sh --ssl    add HTTPS with Let's Encrypt (run once DNS points at this server)
#   ./deploy/install.sh --nginx  only rewrite the nginx config (no build)
#
# Update later with:  git pull && ./deploy/install.sh
#
# Options (environment variables):
#   DOMAIN=phayuk.com  SITE_NAME=phayuk  WEB_ROOT=/var/www/phayuk  CERTBOT_EMAIL=you@example.com
set -euo pipefail
cd "$(dirname "$0")/.."

DOMAIN="${DOMAIN:-phayuk.com}"
SITE_NAME="${SITE_NAME:-phayuk}"
WEB_ROOT="${WEB_ROOT:-/var/www/$SITE_NAME}"
KEEP_RELEASES="${KEEP_RELEASES:-5}"
NGINX_DIR="${NGINX_DIR:-/etc/nginx}"
SUDO=""; [ "$(id -u)" -ne 0 ] && SUDO="sudo"

say() { printf '\n\033[1m==> %s\033[0m\n' "$*"; }
die() { printf '\033[31mError:\033[0m %s\n' "$*" >&2; exit 1; }

if [ -d "$NGINX_DIR/sites-enabled" ]; then
  CONF="$NGINX_DIR/sites-available/$SITE_NAME"; LINK="$NGINX_DIR/sites-enabled/$SITE_NAME"
else
  CONF="$NGINX_DIR/conf.d/$SITE_NAME.conf"; LINK=""
fi

# ---------------------------------------------------------------- nginx config
# The config is regenerated on every run from deploy/*.conf, so the repo is the source of truth.
# HTTPS blocks are included automatically once a certificate exists.
CERT_DIR="${CERT_DIR:-/etc/letsencrypt/live/$DOMAIN}"
write_nginx() {
  local tmp ssl www_ssl template backup=""
  tmp="$(mktemp)"
  if $SUDO test -f "$CERT_DIR/fullchain.pem"; then
    template=deploy/nginx-ssl.conf
    ssl="    ssl_certificate $CERT_DIR/fullchain.pem;\n    ssl_certificate_key $CERT_DIR/privkey.pem;"
    $SUDO test -f /etc/letsencrypt/options-ssl-nginx.conf && ssl+="\n    include /etc/letsencrypt/options-ssl-nginx.conf;"
    $SUDO test -f /etc/letsencrypt/ssl-dhparams.pem && ssl+="\n    ssl_dhparam /etc/letsencrypt/ssl-dhparams.pem;"
    www_ssl=""
    if $SUDO openssl x509 -in "$CERT_DIR/fullchain.pem" -noout -text 2>/dev/null | grep -q "DNS:www.$DOMAIN"; then
      www_ssl="\n# www -> bare domain over https\nserver {\n    listen 443 ssl http2;\n    listen [::]:443 ssl http2;\n    server_name www.$DOMAIN;\n$ssl\n    return 301 https://$DOMAIN\$request_uri;\n}"
    fi
  else
    template=deploy/nginx.conf; ssl=""; www_ssl=""
  fi
  sed -e '/__RULES__/{r deploy/nginx-rules.conf' -e 'd}' "$template" \
    | awk -v ssl="$ssl" -v www="$www_ssl" '{ if ($0 == "__SSL__") print ssl; else if ($0 == "__WWW_SSL__") print www; else print }' \
    | sed -e 's/\\n/\n/g' -e "s#__DOMAIN__#$DOMAIN#g" -e "s#__ROOT__#$WEB_ROOT#g" > "$tmp"

  if $SUDO test -e "$CONF"; then
    if $SUDO cmp -s "$tmp" "$CONF"; then rm -f "$tmp"; echo "nginx config unchanged."; return 0; fi
    backup="$CONF.bak.$(date +%s)"
    $SUDO cp "$CONF" "$backup"
  fi
  say "Writing nginx site $CONF ($( [ "$template" = deploy/nginx-ssl.conf ] && echo HTTPS || echo HTTP only ))"
  $SUDO cp "$tmp" "$CONF"; rm -f "$tmp"
  [ -n "$LINK" ] && $SUDO ln -sfn "$CONF" "$LINK"
  if ! $SUDO nginx -t; then
    if [ -n "$backup" ]; then $SUDO cp "$backup" "$CONF"; else $SUDO rm -f "${LINK:-$CONF}"; fi
    die "nginx rejected the new config, so the previous one was restored. Your other site is unaffected."
  fi
}

# ---------------------------------------------------------------- HTTPS
if [ "${1:-}" = "--ssl" ]; then
  command -v certbot >/dev/null || die "certbot is not installed. Run: $SUDO apt install -y certbot python3-certbot-nginx"
  [ -e "$CONF" ] || die "Run ./deploy/install.sh first so the nginx site exists."

  # Only request names whose DNS already points at this server (FORCE=1 skips the check,
  # e.g. when the records are proxied through Cloudflare).
  MY_IPS=" $(hostname -I 2>/dev/null) "
  ARGS=(); NAMES=()
  for d in "$DOMAIN" "www.$DOMAIN"; do
    ips="$(getent ahostsv4 "$d" | awk '{print $1}' | sort -u | tr '\n' ' ')"
    match=0; for ip in $ips; do [[ "$MY_IPS" == *" $ip "* ]] && match=1; done
    if [ "$match" = 1 ] || [ "${FORCE:-0}" = 1 ]; then
      echo "  ok    $d -> ${ips:-?}"; ARGS+=(-d "$d"); NAMES+=("$d")
    else
      echo "  skip  $d -> ${ips:-no record} (this server: $(echo $MY_IPS))"
    fi
  done
  [ ${#ARGS[@]} -gt 0 ] || die "No domain points at this server yet. Update DNS, wait a few minutes, then retry."

  say "Requesting certificate for: ${NAMES[*]}"
  # certonly: certbot only fetches the certificate; this script writes the nginx config itself.
  $SUDO certbot certonly --nginx "${ARGS[@]}" --cert-name "$DOMAIN" --expand --non-interactive --agree-tos \
    --deploy-hook "systemctl reload nginx" \
    ${CERTBOT_EMAIL:+-m "$CERTBOT_EMAIL"} ${CERTBOT_EMAIL:---register-unsafely-without-email}
  write_nginx
  $SUDO systemctl reload nginx
  say "HTTPS enabled for: ${NAMES[*]}"
  [ ${#NAMES[@]} -eq 2 ] || echo "Once www.$DOMAIN points here too, run --ssl again to add it to the certificate."
  exit 0
fi

if [ "${1:-}" = "--nginx" ]; then
  write_nginx
  $SUDO systemctl reload nginx
  say "nginx config updated."
  exit 0
fi

# ---------------------------------------------------------------- checks
command -v nginx >/dev/null || die "nginx is not installed."
command -v node >/dev/null || die "Node.js 22.23+ is required. See the 'Install Node' step in README.md."
node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=23)?0:1)' \
  || die "Node $(node -v) is too old. Astro needs 22.23 or newer."

# ---------------------------------------------------------------- build
say "Installing dependencies"
npm ci --no-audit --no-fund
say "Building site"
ASTRO_TELEMETRY_DISABLED=1 npm run build

# ---------------------------------------------------------------- publish
RELEASE="$(date +%Y%m%d-%H%M%S)"
say "Publishing release $RELEASE to $WEB_ROOT"
$SUDO mkdir -p "$WEB_ROOT/releases/$RELEASE"
$SUDO cp -a frontend/dist/. "$WEB_ROOT/releases/$RELEASE/"
$SUDO chmod -R a+rX "$WEB_ROOT/releases/$RELEASE"
$SUDO ln -sfn "releases/$RELEASE" "$WEB_ROOT/current.tmp"
$SUDO mv -Tf "$WEB_ROOT/current.tmp" "$WEB_ROOT/current"
# keep the newest $KEEP_RELEASES releases
ls -1dt "$WEB_ROOT"/releases/* | tail -n +$((KEEP_RELEASES + 1)) | xargs -r $SUDO rm -rf

# ---------------------------------------------------------------- nginx
write_nginx

$SUDO nginx -t && $SUDO systemctl reload nginx
if $SUDO test -f "$CERT_DIR/fullchain.pem"; then say "Live: https://$DOMAIN  (release $RELEASE)"
else say "Live: http://$DOMAIN  (release $RELEASE)"; echo "Next: ./deploy/install.sh --ssl"; fi
