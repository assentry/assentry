import "dotenv/config";
import app from "./app";
import { runActivityNotices } from "./lib/activityNotices";
import { runReach } from "./lib/reach";

// Long-running server (local development, or any host that runs `npm start`).
// On Vercel the same app is served by api/index.js instead, and a schedule
// calls /internal/reach.
const port = Number(process.env.PORT) || 4000;
app.listen(port, () => {
  console.log(`Assentry core listening on http://localhost:${port}`);
});

// Here the server runs both jobs itself, every 15 seconds: what is waiting on
// the person, and what their agents have been doing.
if (process.env.REACH_JOB !== "off") {
  setInterval(() => {
    runReach().catch((err) => console.error("[reach]", err));
    runActivityNotices().catch((err) => console.error("[activity]", err));
  }, 15_000).unref();
}
