#!/bin/bash
# Instala Señales en el VPS, junto a Vocero, con su subdominio y HTTPS.
# Uso (una vez):  bash /opt/senales/scripts/instalar.sh
set -euo pipefail
cd "$(dirname "$0")/.."
APP_DIR=$(pwd)
VOCERO=/opt/vocero

echo "== Instalación de Señales =="
command -v docker >/dev/null || { echo "ERROR: Docker no está instalado"; exit 1; }
[ -d "$VOCERO" ] || { echo "ERROR: no encuentro Vocero en $VOCERO"; exit 1; }

# 1. Caddy de Vocero debe leer sitios extra (carpeta caddy.d).
if ! grep -q "caddy.d" "$VOCERO/docker-compose.yml"; then
  echo "ERROR: tu Vocero aún no tiene la carpeta caddy.d. Corre primero:  vocero-actualizar"
  echo "       y cuando diga VOCERO ACTUALIZADO, vuelve a correr este instalador."
  exit 1
fi

# 2. Subdominio.
BASE=$(grep -E '^DOMAIN=' "$VOCERO/.env" | cut -d= -f2- | tr -d '"' || true)
DEF="senales.${BASE:-vocero-bisono.tech}"
read -r -p "Subdominio [$DEF]: " SUB
SUB=${SUB:-$DEF}
IP=$(curl -s --max-time 5 https://api.ipify.org || hostname -I | awk '{print $1}')
DNS=$(getent hosts "$SUB" | awk '{print $1}' | head -1 || true)
if [ "$DNS" != "$IP" ]; then
  echo "AVISO: $SUB apunta a '${DNS:-nada}' y este VPS es $IP."
  echo "       Crea el registro DNS tipo A «${SUB%%.*}» → $IP. El HTTPS se activa solo cuando el DNS llegue."
fi

# 3. .env con la contraseña (escrita aquí, nunca en un chat).
if [ ! -f .env ]; then
  while true; do
    read -r -s -p "Elige la contraseña para entrar (8+ caracteres): " P1; echo
    read -r -s -p "Repítela: " P2; echo
    [ "$P1" = "$P2" ] && [ ${#P1} -ge 8 ] && break
    echo "No coinciden o es muy corta. Otra vez."
  done
  read -r -s -p "Pega tu llave de Twelve Data (no se mostrará): " KEY; echo
  KEY=$(printf '%s' "$KEY" | tr -d '[:space:]')
  umask 077
  {
    echo "SENALES_PASSWORD=$P1"
    echo "SESSION_SECRET=$(head -c 32 /dev/urandom | base64 | tr -d '/+=' )"
    echo "SENALES_TZ=America/Santo_Domingo"
    echo "TWELVEDATA_API_KEY=$KEY"
  } > .env
  echo "Contraseña guardada en $APP_DIR/.env"
fi

# 4. Red de Docker de Vocero (donde vive Caddy).
NET=$(docker inspect "$(cd "$VOCERO" && docker compose ps -q caddy)" --format '{{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}' | awk '{print $1}')
[ -n "$NET" ] || { echo "ERROR: Caddy de Vocero no está corriendo"; exit 1; }
grep -q '^VOCERO_NETWORK=' .env && sed -i "s/^VOCERO_NETWORK=.*/VOCERO_NETWORK=$NET/" .env || echo "VOCERO_NETWORK=$NET" >> .env

# 5. Compilar y arrancar.
echo "-- Compilando Señales…"
docker compose build
docker compose up -d

# 6. Subdominio en Caddy de Vocero.
cat > "$VOCERO/caddy.d/senales.caddy" <<CADDY
$SUB {
	reverse_proxy senales:3100
	encode gzip
}
CADDY
(cd "$VOCERO" && docker compose exec -T caddy caddy reload --config /etc/caddy/Caddyfile) \
  || (cd "$VOCERO" && docker compose restart caddy)

install -m 755 scripts/senales-actualizar /usr/local/bin/senales-actualizar
echo
echo "SEÑALES INSTALADO → https://$SUB"
echo "Para actualizar en el futuro escribe:  senales-actualizar"
