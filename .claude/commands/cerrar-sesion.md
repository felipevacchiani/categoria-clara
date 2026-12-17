---
description: Cierra la sesión. Corre los tests, actualiza STATUS.md y deja el commit listo.
---

Cerrá la sesión de trabajo en este orden:

1. Corré `npm test`. Si falla, frená y mostrame qué falló. No sigas.
2. Actualizá `STATUS.md`:
   - "Última actualización" con la fecha de hoy.
   - Lo terminado en esta sesión pasa a "En producción" (o a "En curso" si quedó en una rama).
   - Actualizá "En curso" y "Próximo" con lo que quedó pendiente.
   - Si tomé una decisión nueva, sumala a "Decisiones vigentes".
   - Mantenelo en unas 40 líneas como máximo: resumí o borrá lo viejo.
3. Revisá `git diff --cached` y `git status`: que no haya claves, tokens, `.env`, `release.json` ni `.sqlite`.
4. Hacé commit con un mensaje corto en español que diga qué cambió.
5. **No hagas push.** Decime en qué rama quedó y preguntame si subo. Si la rama es `main`, avisame que el push publica en producción.

Al final, resumime en 3 líneas como máximo: qué se hizo, qué quedó pendiente y en qué rama está.
