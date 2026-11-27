import { createApp } from "./app";
import { env } from "./config/env";
import { startDailyQrRotationScheduler } from "./services/qr.service";
import { startTableCleaningSweeper } from "./services/table-lifecycle.service";

const app = createApp();
startTableCleaningSweeper();
startDailyQrRotationScheduler(env.FRONTEND_ORIGIN, env.QR_DAILY_ROTATION_HOUR);

app.listen(env.PORT, () => {
  console.log(`Qimatu Cafe Backend listening on http://localhost:${env.PORT}`);
  console.log(`CORS allowed origin: ${env.FRONTEND_ORIGIN}`);
  console.log(
    `ESC/POS thermal printer: ${
      env.PRINTER_ENABLED
        ? `ENABLED (tcp://${env.PRINTER_HOST}:${env.PRINTER_PORT})`
        : "DRY-RUN MODE (set PRINTER_ENABLED=true in .env to print to TCP/9100)"
    }`
  );
});
