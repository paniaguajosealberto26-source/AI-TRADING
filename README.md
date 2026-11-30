# Señales

Catalogador de señales binarias para EURUSD: genera listas en el formato

```
EURUSD,CALL,05:19,1
EURUSD,PUT,05:38,1
```

y después compara cada señal con la vela real para medir el acierto (sin
gale y con G1).

## Cómo calcula

Para cada horario del día mira de qué color cerró esa vela (1, 5 o 15 min) en
los últimos N días hábiles. Si se repitió en al menos el % elegido, entra en
la lista: verde → CALL, roja → PUT. Las velas son de Twelve Data (API oficial,
plan gratis con llave); los pares OTC no están disponibles.

Que un horario se haya repetido en el pasado **no garantiza** que se repita:
la pestaña «Resultados reales» dice si de verdad funciona. Con un pago de
~80 % hace falta acertar más del 55–56 % sostenido para no perder.

## Importar lista (iqsinais u otro catalogador)

Pestaña **Importar lista**: pega la lista (`EURUSD,CALL,05:19,1`,
`EURUSD-OTC,PUT,10:05,5`…) y elige la probabilidad mínima (85 %).

- **Mercado real:** cada señal se recalcula con las velas de los días
  anteriores; queda **confirmada** si acertó al menos el mínimo, si no
  **descartada**. Luego se verifica sola con la vela real.
- **OTC:** no hay velas públicas. Marcas cómo salió cada señal (WIN, WIN G1,
  LOSS, empate); con 5 resultados de ese par en esa hora, la app empieza a
  filtrar por tu acierto real.
- **¿Sirve el filtro?** compara el acierto real de las elegidas contra las
  descartadas.

## Instalar en el VPS (junto a Vocero)

1. DNS: registro **A** `senales` → IP del VPS.
2. Vocero actualizado (`vocero-actualizar`), para que Caddy lea `caddy.d`.
3. En la terminal del VPS:

```bash
git clone https://github.com/paniaguajosealberto26-source/AI-TRADING.git /opt/senales
bash /opt/senales/scripts/instalar.sh
```

El instalador pide el subdominio, la contraseña para entrar y la llave de
Twelve Data (se guardan en `/opt/senales/.env`, nunca en el repositorio). Para actualizar: `senales-actualizar`.

## Desarrollo

```bash
npm test                 # pruebas unitarias
node scripts/e2e.mjs     # punta a punta (requiere Playwright)
SENALES_PASSWORD=... SESSION_SECRET=... COOKIE_SECURE=0 npm start
```
