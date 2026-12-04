# Monitor ICP+ — Toma de huellas / TIE (Barcelona)

Monitor de disponibilidad con Node.js + Playwright. Ofrece Firefox de Playwright,
Firefox instalado mediante WebDriver BiDi, CamoFox (Camoufox mediante servidor local),
Chrome normal y Chrome de SeleniumBase mediante CDP. **No reserva citas**:
se detiene ante una pantalla reconocible de selección de oficina/fecha/hora,
emite un aviso de Windows y deja la ventana para que una persona continúe.
Una pantalla desconocida produce un aviso de revisión distinto.
Puede rellenar opcionalmente el teléfono y los dos campos de correo sin enviar
el formulario; la selección de oficina/fecha/hora y la reserva quedan a cargo de la persona.

La detección real de disponibilidad sigue siendo experimental. Una respuesta
«no hay citas», incluidos los códigos 0017/0501, no demuestra por sí sola ni la
ausencia de citas ni un bloqueo por automatización. Véase
[el informe de investigación](docs/browser-research.md).

## Preparación (Windows, sesión de escritorio abierta)

Requisitos: Node >=20.12 y Python 3.12. Para probar todos los perfiles instala
Google Chrome y Mozilla Firefox.

```powershell
npm ci
npx playwright install firefox
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements-lock.txt
.\.venv\Scripts\python.exe -m camoufox fetch
Copy-Item .env.example .env
```

Edita **solo `.env`**, que Git ignora. Sustituye `CITA_NIE`, `CITA_NOMBRE` y
`CITA_NACIONALIDAD` (país de nacionalidad del desplegable de ICP+).
Para `CITA_PYTHON`, usa la ruta a `.venv/Scripts/python.exe` de tu clon.
No publiques ese archivo ni pegues datos privados en issues o conversaciones.

Para preparar los datos de contacto, configura también `CITA_TELEFONO` y
`CITA_EMAIL` en `.env`. Ambos vacíos desactivan el relleno. Después de detectar
posible disponibilidad, el aviso se inicia inmediatamente y se rellenan solo
los tres campos reconocibles de teléfono, correo y confirmación del correo,
en un mismo formulario del portal ICP+. Si aparecen después de que continúes
manualmente, el monitor espera y los rellena entonces. No pulsa Continuar,
no elige oficina/fecha/hora ni envía datos de contacto o una reserva mediante un botón.
El portal puede recibir cambios de campo durante el relleno; revisa los datos antes de enviarlos.

El relleno se intenta una sola vez al reconocer el formulario. Si hay valores
distintos ya escritos, deja el formulario para revisión sin reemplazarlos. Una
página caducada, bloqueada, con CAPTCHA o de otro origen no recibe los datos.
La consola informa `contacto preparado` o `contacto pendiente`, con un motivo
`contact_prefill_*`, sin imprimir teléfono ni correo. La opción necesita un
reinicio del monitor para cargar cambios de código o de `.env`.

```powershell
# Verificar que Windows muestra el aviso (sin consultar el portal):
node .\cita-regreso.cjs --probar-aviso

# Una consulta con SeleniumBase, sin Cl@ve:
node --env-file=.env .\cita-regreso.cjs --browser=seleniumbase --una-consulta

# Monitor con avisos solo en Windows, cualquier oficina de Barcelona:
node --env-file=.env .\cita-regreso.cjs --browser=seleniumbase --certificado --solo-cualquiera

# El mismo monitor con avisos adicionales al móvil por Telegram:
node --env-file=.env .\cita-regreso.cjs --browser=seleniumbase --certificado --solo-cualquiera --telegram

# Añadir también la captura del navegador a cada aviso de entrega manual:
node --env-file=.env .\cita-regreso.cjs --browser=seleniumbase --certificado --solo-cualquiera --telegram --telegram-screenshot

# Diagnóstico público: llega al formulario sin rellenar ni enviar NIE/nombre:
node .\cita-regreso.cjs --browser=chrome --diagnostico
```

Firefox sigue siendo el navegador predeterminado. `--browser=chrome` usa Chrome
lanzado por Playwright; `--browser=seleniumbase` usa un perfil independiente y
un helper de Python local. No se usa el perfil personal de Chrome.

## Perfil de pruebas de Firefox BiDi

`--browser=firefox-bidi` abre Firefox instalado en una ventana visible. Usa
`profiles/firefox-bidi/` para consultas sin Cl@ve y `profiles/firefox-bidi-certificado/`
para `--certificado`. Los perfiles se guardan localmente y están excluidos de Git.
Para una instalación fuera de la ruta habitual, indica el ejecutable en `CITA_FIREFOX_EXE`.

```powershell
node --env-file=.env .\cita-regreso.cjs --browser=firefox-bidi --solo-cualquiera --cambio-navegador
```

Escribe `browser seleniumbase` en la consola del monitor para cambiar de perfil
y `browser firefox-bidi` para volver. El cambio se aplica antes de la siguiente
consulta programada. Conserva la oficina pendiente, el límite de consultas y las
esperas de reintento, incluido `Retry-After`. Cada navegador usa las cookies de su
propio perfil. Si falla el arranque, la siguiente consulta usa el navegador anterior.
Durante una entrega manual, la ventana sigue disponible hasta que la cierres.
Firefox BiDi deja los CAPTCHA para revisión manual.

El icono de robot y las franjas en la barra de direcciones indican que Firefox
está bajo control de WebDriver. El modo de SeleniumBase pertenece al perfil
`seleniumbase` de Chromium. Para investigar una respuesta de ICP+, revisa
`result`, `httpStatus` y `reason` en la consola del monitor.

## Perfil CamoFox (servidor local stealth)

`--browser=camofox` inicia Camoufox como servidor local de Playwright en `127.0.0.1`
mediante `scripts/camofox_bridge.py` (en el entorno `.venv`) y conecta desde Node con
el cliente compatible `playwright-core-camofox`. Mantiene el mismo flujo que
`seleniumbase` (con o sin `--certificado`, `--solo-cualquiera`, `--telegram`,
`--telegram-screenshot`, `--observar`, relleno de contacto y entrega manual).
El proceso helper de Python no recibe variables `CITA_*`, identidad ni certificados.

```powershell
# Monitor con CamoFox y cambio de navegador en caliente:
node --env-file=.env .\cita-regreso.cjs --browser=camofox --certificado --solo-cualquiera --cambio-navegador

# Con observador local:
node --env-file=.env .\cita-regreso.cjs --browser=camofox --certificado --solo-cualquiera --cambio-navegador --observar
```

Escribe `browser seleniumbase` en la consola del monitor para cambiar a SeleniumBase
y `browser camofox` para volver. CamoFox deja los CAPTCHA para revisión manual y
no modifica el funcionamiento del resto de perfiles (`firefox`, `firefox-bidi`,
`chrome`, `seleniumbase`).

## Certificado

`--certificado` conserva la configuración existente de PEM, clave privada
**cifrada** y archivo de contraseña. Configura en `.env`:

- `CITA_CERT_PEM`: ruta al certificado PEM.
- `CITA_KEY_PEM`: ruta a la clave PEM cifrada.
- `CITA_CERT_PASS_FILE`: ruta al archivo de contraseña.

Se presentan únicamente a `https://pasarela-ident.clave.gob.es`. Los valores
predeterminados son `cert.pem`, `key.pem` y `.p12pass` junto al script. No se
importan certificados en Windows ni se cambian políticas de Chrome. Si falla
Cl@ve, se solicita revisión; no se cambia automáticamente a la ruta sin Cl@ve.
En Firefox BiDi con `--certificado`, Playwright usa un proxy local que valida el
servidor del origen del certificado. Para conectar con ese proxy, Playwright
activa `acceptInsecureCerts` en la sesión, lo que también permite errores de TLS
en otros sitios. El perfil Firefox BiDi sin certificado usa la validación normal
del navegador.

## Avisos de Telegram al móvil

**Telegram es opcional y está desactivado por defecto.** Añade `--telegram` al
comando del monitor para activarlo en esa ejecución. Sin la opción, solo avisa
en Windows aunque el token y el chat estén guardados en `.env`; no hace peticiones
a Telegram. No necesitas borrar las credenciales para desactivarlo.

Los avisos de Windows siguen activos. Con `--telegram`, se añaden avisos de posible
disponibilidad y de entrega manual (revisión, CAPTCHA o caducidad repetida).
Las pausas, recuperaciones y reinicios automáticos de una solicitud no generan
mensajes al móvil. Cada evento envía un solo mensaje; el pitido periódico
continúa siendo local. El ordenador debe seguir encendido y conectado.

1. Crea un bot dedicado con `/newbot` en el [BotFather oficial](https://t.me/BotFather).
2. Guarda el token únicamente en `CITA_TELEGRAM_TOKEN` dentro de `.env`.
   Deja `CITA_TELEGRAM_CHAT_ID` vacío para enlazarlo; no publiques el token ni
   lo pongas en `.env.example`, capturas o URLs del navegador.
3. Ejecuta la configuración y abre en tu Telegram el enlace temporal que muestra:

```powershell
node --env-file=.env .\scripts\setup-telegram.cjs
```

Pulsa **Start/Iniciar** en ese enlace antes de dos minutos. Solo se acepta el
chat privado que envía el código temporal; se guarda su ID en `.env` y se envía
un mensaje de prueba. Si `.env` cambia durante el enlace, no sobrescribe esos
cambios. Usa un bot dedicado sin webhook ni otro consumidor de `getUpdates`.
No se eliminan webhooks ni se cambian otros ajustes de un bot existente.

```powershell
# Probar solo Telegram, sin abrir navegador ni consultar ICP+:
node --env-file=.env .\cita-regreso.cjs --probar-telegram

# Probar solo Windows (predeterminado):
node --env-file=.env .\cita-regreso.cjs --probar-aviso

# Probar Windows y Telegram:
node --env-file=.env .\cita-regreso.cjs --probar-aviso --telegram
```

`--probar-telegram` y la configuración inicial solicitan expresamente un envío
de prueba: no requieren además `--telegram` y no consultan ICP+.

Reinicia el monitor para cargar código o ajustes nuevos. Telegram y Windows se
envían en paralelo: un fallo de un canal no desactiva el otro y no retrasa el
relleno de contacto. Telegram tiene un límite de cinco segundos por envío y no
reintenta automáticamente, evitando duplicados cuando el resultado es incierto.
Los mensajes usan textos fijos y hora de Madrid; no incluyen NIE, nombre,
teléfono, correo, capturas ni certificados. Las credenciales tampoco se pasan al
helper de SeleniumBase. Activarlo requiere `--telegram` y ambos valores configurados.

### Captura opcional del navegador

Añade **`--telegram-screenshot` junto con `--telegram`** para recibir también la
vista del navegador en los avisos de posible disponibilidad o entrega manual.
El aviso de texto se envía primero; la captura lo sigue como foto con el mismo
texto en el pie y sin otro sonido de notificación. Las esperas y reintentos
automáticos no envían imágenes. Sin esta opción, Telegram sigue siendo solo texto.

Se captura únicamente el área visible de la página ICP+ del monitor, sin navegar,
seleccionar ni reservar. Los campos de texto/contraseña/correo/teléfono y los
textos que coinciden con los datos privados conocidos se tapan en la captura;
los valores del formulario no se modifican. Es una protección parcial: otros
datos de la página podrían seguir visibles y la imagen se envía a Telegram.
La opción autoriza esa imagen solo al chat privado configurado.

La captura tiene un límite de cinco segundos y la subida, de cinco. Si falla
cualquiera, se mantiene el aviso original de texto. La aplicación no guarda la
imagen en disco: permanece en memoria para enviarla. No se capturan otros sitios
ni la ventana de autenticación Cl@ve. Reinicia el monitor para cargar la opción.
`--probar-telegram` y `--probar-aviso` siguen siendo pruebas de texto sin navegador.

La consola distingue ahora «Captura no generada» de «Captura generada; subida
no confirmada». El motivo indica `capture_timeout`, `page_changed`,
`page_unavailable`, `origin_not_allowed` o `capture_failed`; una subida fallida
conserva su estado y, si está disponible, el código HTTP/API numérico. No imprime
URLs, respuestas del servidor ni datos privados. La línea antigua «Captura no
confirmada» no permite deducir retrospectivamente en qué fase falló.

Referencia de imágenes: [Telegram sendPhoto](https://core.telegram.org/bots/api#sendphoto).

«Telegram aceptó el mensaje» significa que su API respondió correctamente; no
demuestra que el móvil lo mostrara, sonara o lo leyeras. Comprueba la recepción
real de la prueba y los permisos de notificación/No molestar del móvil. La reserva
se completa en el navegador del ordenador que conserva la sesión.

Referencia: [Bot API de Telegram](https://core.telegram.org/bots/api#sendmessage)
y [enlaces privados de bots](https://core.telegram.org/bots/features#deep-linking).

## Funcionamiento y opciones

- Pausa predeterminada de **120 s** entre consultas completadas; mínimo de 85 s,
  incluso al cambiar de ronda u oficina. `--pausa=SEGUNDOS` permite aumentarla.
  Cada espera entre consultas añade una variación aleatoria positiva (hasta +20 %,
  máximo +60 s) sin bajar nunca del mínimo ni de `Retry-After`; las pausas entre
  pasos dentro de una consulta también varían aleatoriamente (±30 %).
- El mensaje concreto de ICP+ "Se ha producido un error en el sistema, por favor
  inténtelo de nuevo" se trata como fallo temporal aunque devuelva HTTP 200.
  Los errores de validación desconocidos siguen requiriendo revisión.
- `Retry-After` puede prolongar cualquier espera. Tras tres fallos consecutivos
  (rechazo o error temporal), entra en una pausa de **15 min** y hace una sola
  consulta de prueba en la misma sesión. Si sigue bloqueado, espera **30 min**,
  luego **60 min**; las siguientes pausas siguen en 60 min. Un `Retry-After` más
  largo siempre prevalece. No se borran cookies ni caché ni se recrea el navegador.
- Una consulta normal tras la pausa reanuda automáticamente la vigilancia y
  reinicia la progresión de pausas. Windows recibe avisos al pausar y al recuperar
  el servicio; la consola registra `enfriamiento`/`reanudado`, `waitSeconds` y
  `retryAt` (UTC). La fecha indica el momento más temprano previsto para reintentar.
- Cerrar la ventana o pulsar Ctrl+C interrumpe la pausa inmediatamente. CAPTCHA
  no resuelto o página desconocida siguen requiriendo revisión.
  `--una-consulta`, `--max-consultas` y el límite de investigación siguen vigentes:
  no se hacen reintentos fuera de esos límites.
- Si ICP+ indica que la solicitud ha caducado por inactividad, se inicia de nuevo
  el flujo desde Barcelona, con la misma oficina, identidad y autenticación,
  tras la pausa normal (o un `Retry-After` mayor). Se conservan el navegador,
  las cookies y el estado de los bloqueos anteriores. Se permiten **dos reinicios**
  sin completar una consulta normal; una tercera caducidad requiere revisión.
  La consola conserva `sesión caducada` como diagnóstico y añade el motivo
  `session_restart_scheduled` o `session_restart_limit`. Windows avisa del
  reinicio programado y de la recuperación. Una consulta normal restablece el límite.
- `--solo-cualquiera` consulta únicamente «Cualquier oficina». Sin esa opción,
  recorre oficinas e intercala «Cualquier oficina» cada cinco oficinas.
- `--desde=OFICINA` reanuda desde una coincidencia única. Combinado con
  `--una-consulta`, consulta únicamente esa oficina.
- `--max-consultas=N` limita el número de intentos; incluye fallos de apertura.
  `--una-consulta` equivale a un intento y no reintenta fallos.
- `--diagnostico` hace un intento por defecto y no lee datos del solicitante;
  admite `--max-consultas=N` para repetir el diagnóstico público.
- `--red` añade metadatos de navegación sin URLs, cuerpos, cabeceras ni cookies.
- SeleniumBase intenta su manejador de CAPTCHA una vez por episodio. Un proceso
  separado limita la ejecución a 55 s y termina antes de la entrega al usuario.
  La página se vuelve a clasificar: que el método termine no prueba que haya
  resuelto el desafío. Si no puede continuar, avisa y se detiene.
- Una posible disponibilidad, pantalla desconocida o caducidad repetida detiene
  las consultas y la navegación automática. Solo después de posible disponibilidad
  puede continuar el relleno opcional de contacto descrito arriba.
  El aviso suena cada 20 s durante hasta 10 min; la ventana
  y el contexto permanecen abiertos hasta que la persona los cierre.
- Windows puede ocultar avisos por su configuración o modo de concentración.
  El pitido y el mensaje de consola sirven como aviso adicional.

La salida JSON contiene hora UTC, navegador, autenticación, oficina, etapa,
HTTP, resultado, código de respuesta y motivo enumerado de revisión o relleno. No guarda texto de página, datos del
solicitante ni material del certificado. `artifacts/` contiene únicamente
caché local de oficinas y, si ejecutas la investigación, registros sanitizados;
Git ignora esa carpeta. Las oficinas sin trámite se revisan cada diez rondas.

## Pruebas y comparación reproducible

```powershell
npm test
npm run test:browser
.\.venv\Scripts\python.exe -m unittest discover -s test -p test_bridge.py
.\.venv\Scripts\python.exe -m unittest discover -s test -p test_watch_monitor.py

# Comparación local de Firefox de Playwright y Firefox instalado por BiDi:
node .\scripts\research.cjs --firefox-local

# Comprobación local de CamoFox en 127.0.0.1 (sin .env):
node .\scripts\research.cjs --camofox-local

# Comparación real: Firefox/Chrome/SeleniumBase, con y sin certificado.
# Una consulta por combinación, secuencial y con >=120 s entre consultas:
node --env-file=.env .\scripts\research.cjs --repeticiones=1

# Prueba periódica real: tres consultas SeleniumBase con certificado:
node --env-file=.env .\scripts\research.cjs --humo
```

`--firefox-local` carga la misma página en `127.0.0.1` con perfiles temporales y
emite una línea JSON por navegador con `navigator.webdriver`, agente de usuario,
idioma, dimensiones de la ventana gráfica y escala de píxeles. Usa la instalación
de Firefox configurada en `CITA_FIREFOX_EXE` cuando se indica. La prueba funciona
sin `.env` y mide valores del navegador en una página local.

La comparación real admite `--repeticiones=2` (predeterminado), limita el trabajo
automático a 45 min entre consultas y se detiene tras cualquier entrega al
usuario. `--browser=firefox-bidi` selecciona solo el perfil de pruebas instalado.
No la ejecutes en paralelo con otro monitor. Compara manualmente el
mismo trámite, oficina, solicitante y autenticación en un Chrome normal, sin
seleccionar ni reservar una cita.

Las pruebas de navegador usan exclusivamente fixtures locales y una identidad
sintética. La prueba mTLS genera certificados sintéticos temporales; solo esa
prueba acepta el certificado de servidor autofirmado. Requiere OpenSSL en
`C:/Strawberry/c/bin/openssl.exe` o la variable `OPENSSL` con la ruta correspondiente.

## Observador de larga duracion (sin reiniciar el monitor)

Para Firefox BiDi o una prueba con cambios de navegador, arranca el monitor con
`--observar`. El monitor imprime su PID y ofrece al observador local estados de
la pestaña activa y capturas de posible disponibilidad. El observador sigue la
pestaña del perfil activo aunque cambies de navegador.

```powershell
# En la consola del monitor
node --env-file=.env .\cita-regreso.cjs --browser=firefox-bidi --solo-cualquiera --cambio-navegador --observar

# En otra consola, sustituye PID_NODE por el PID que mostró el monitor
.\.venv\Scripts\python.exe scripts/watch_monitor.py --monitor-pid PID_NODE --puente --output artifacts/overnight
```

Para conectar por CDP a un monitor SeleniumBase ya abierto, usa su PID y el
puerto CDP del navegador. Ambos modos de observación son de solo lectura y
muestrean la página que ya está abierta.

```powershell
.\.venv\Scripts\python.exe scripts/watch_monitor.py --monitor-pid PID_NODE --port PUERTO_CDP --output artifacts/overnight
```

Cada 30 s escribe `observations.jsonl`, `status.json` y `report.md`. Los tiempos
legibles usan Europe/Madrid. Son muestras del estado del navegador, no recuentos
de consultas ni pruebas de la hora exacta de apertura de una cita. Una pantalla
con posibles opciones de cita se conserva como captura PNG privada para revision.
El monitor principal sigue gestionando los avisos de Windows y la entrega manual.
El informe marca intervalos de mas de 90 s sin observaciones y distingue un
monitor detenido de uno activo; no permite concluir nada sobre citas en esos huecos.

El observador puede ejecutarse como proceso independiente del chat. En Windows
mantiene una solicitud temporal para evitar la suspension automatica mientras
observa; no cambia el plan de energia y libera la solicitud al terminar. No evita
un apagado, la suspension manual ni el cierre de la tapa. Mantener el equipo
encendido y conectado a corriente sigue siendo necesario. Termina cuando sale
el PID original del monitor. Puede reiniciarse conservando el historial local.

Todo el directorio `artifacts/` queda fuera de Git. Las capturas pueden contener
datos del solicitante: son evidencia privada y no se deben publicar. El observador
no incorpora revision humana/IA continua ni avisos externos por correo/telefono.
