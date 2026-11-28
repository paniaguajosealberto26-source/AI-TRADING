#!/bin/bash
# Cambia la llave de Twelve Data en /opt/senales/.env y reinicia la app.
# Uso: bash /opt/senales/scripts/cambiar-llave.sh
set -euo pipefail
cd "$(dirname "$0")/.."
read -r -s -p "Pega tu llave de Twelve Data (no se mostrará): " KEY; echo
KEY=$(printf '%s' "$KEY" | tr -d '[:space:]')
[ ${#KEY} -ge 16 ] || { echo "ERROR: la llave parece incompleta (${#KEY} caracteres)."; exit 1; }
if grep -q '^TWELVEDATA_API_KEY=' .env; then
  sed -i "s/^TWELVEDATA_API_KEY=.*/TWELVEDATA_API_KEY=$KEY/" .env
else
  echo "TWELVEDATA_API_KEY=$KEY" >> .env
fi
docker compose up -d --force-recreate senales
echo "Llave guardada (${#KEY} caracteres, termina en …${KEY: -4}). App reiniciada."
