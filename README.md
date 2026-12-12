# Bot de comentarios para sorteos de Instagram

Comenta en un reel etiquetando cuentas de tu base, sin repetir combinaciones, con ritmo humano y frenos automáticos.

> Esto viola los Términos de Instagram. Usalo con una cuenta secundaria con historial, nunca con la principal. No hay límites "seguros": los defaults son conservadores, no garantías. Si la base son cuentas que no te conocen, vas a recibir reportes de spam.

## Requisitos

- Node 22.13 o más nuevo.
- Google Chrome instalado (el bot usa tu Chrome real). Si no lo tenés, poné `"browserChannel": "chromium"` y corré `npx playwright install chromium`.
- Correrlo en tu compu, con la conexión de tu casa. Nada de servidores ni VPS.

## Uso

```bash
npm install
cp accounts.example.txt accounts.txt   # cargá tus cuentas, una por línea
npm run login                          # se abre Chrome, te logueás a mano una vez
npm run start -- --reel "https://www.instagram.com/reel/XXXX/"            # simulación, no publica
npm run start -- --reel "https://www.instagram.com/reel/XXXX/" --live     # publica de verdad
npm run status                         # contadores, bloqueos y estado
```

Opciones de `start`: `--tags N` (menciones por comentario, 1 a 5; usá las que piden las bases), `--max N` (tope de esta corrida), `--live`.

La sesión queda en `.ig-profile/` y el historial en `data/bot.db`. Las dos carpetas y `accounts.txt` están en `.gitignore`: el repo es público, no las subas nunca.

## Configuración

`config.json` tiene los defaults. Para cambiar algo sin tocarlo, creá `config.local.json` con solo los campos que querés pisar (también está ignorado por git). Cuenta nueva: bajá `maxPerDay` a 20-30.

| Campo | Default | Qué hace |
|---|---|---|
| `tagsPerComment` | 2 | Menciones por comentario (máx. 5) |
| `maxPerHour` / `maxPerDay` | 15 / 60 | Topes, contados sobre la última hora y las últimas 24 h |
| `minDelaySec` / `maxDelaySec` | 90 / 300 | Pausa aleatoria entre comentarios; 10% de las veces es más larga |
| `sessionMinutes` / `sessionBreakMinutes` | 30-60 / 60-180 | Tandas de actividad y descansos entre tandas |
| `activeHours` | 9 a 23 | Fuera de ese horario no comenta |
| `maxUsesPerAccountPerReel` | 4 | Veces que una misma cuenta puede aparecer en un reel |
| `verifyEvery` | 15 | Cada N comentarios te pregunta si se ven desde otra cuenta. Si decís que no, frena (0 lo desactiva) |
| `blockCooldownHours` | 36 | Enfriamiento tras un "Try again later" |
| `repeatBlockCooldownDays` | 7 | Con 2 bloqueos en una semana: 7 días de pausa y topes a la mitad |
| `templates` | varias | Textos con `{tags}`; nunca repite la plantilla anterior |
| `ownUsername` | "" | Tu cuenta, para no etiquetarte a vos mismo |

## Frenos automáticos

- Si Instagram muestra "Try again later", rechaza el comentario o responde 429: registra el bloqueo, cierra y no vuelve a comentar hasta que pase el enfriamiento.
- Si pide verificación, captcha o perdés la sesión: cierra. Entrá a mano y resolvelo; no lo corras ese día.
- Si no puede confirmar que el comentario llegó: frena por las dudas.
- Ctrl+C termina el comentario en curso y cierra limpio.

## Desarrollo

```bash
npm run typecheck
npm test
```
