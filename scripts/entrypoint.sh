#!/bin/sh
# El volumen /data puede venir con dueño root (Docker lo crea así): se le da
# al usuario «node» y la app corre sin privilegios.
set -e
mkdir -p /data
chown -R node:node /data
exec su-exec node "$@"
