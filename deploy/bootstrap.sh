#!/usr/bin/env bash
# One-time server setup for a fresh Ubuntu 24.04 machine (ARM or x86). Run as root:   bash bootstrap.sh
# It creates the deploy user, a firewall, 2 GB of swap (the frontend build needs the memory on a small server),
# Docker and Caddy. It does not touch the app: clone the repo and add the env files afterwards (docs/GO_LIVE_RUNBOOK.md).
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "run as root"; exit 1; }

apt-get update -y
apt-get install -y docker.io docker-compose-v2 git curl ufw unattended-upgrades debian-keyring debian-archive-keyring apt-transport-https gnupg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
apt-get update -y && apt-get install -y caddy

id deploy >/dev/null 2>&1 || adduser --disabled-password --gecos "" deploy
usermod -aG docker,sudo deploy
mkdir -p /home/deploy/.ssh && cp -n /root/.ssh/authorized_keys /home/deploy/.ssh/authorized_keys
chown -R deploy:deploy /home/deploy/.ssh && chmod 700 /home/deploy/.ssh && chmod 600 /home/deploy/.ssh/authorized_keys
echo "deploy ALL=(ALL) NOPASSWD:ALL" > /etc/sudoers.d/deploy

if ! swapon --show | grep -q /swapfile; then
  fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
  echo "/swapfile none swap sw 0 0" >> /etc/fstab
fi

ufw allow OpenSSH && ufw allow 80/tcp && ufw allow 443/tcp
ufw --force enable
sed -i 's/^#\?PasswordAuthentication .*/PasswordAuthentication no/' /etc/ssh/sshd_config
sed -i 's/^#\?PermitRootLogin .*/PermitRootLogin prohibit-password/' /etc/ssh/sshd_config
systemctl reload ssh || systemctl reload sshd

mkdir -p /srv/plantotravel/env /srv/backups && chown -R deploy:deploy /srv/plantotravel /srv/backups
echo "done. Next: log in as deploy (ssh deploy@THIS_IP), clone the repo into /srv/plantotravel/app, add the env files."
