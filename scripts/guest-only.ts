import { startGuest } from "./local-env";
import { GUEST_PORT } from "./dev";

// Guest menu alone, from the last published data: proves menus stay up with the dashboard/API off.
const guest = await startGuest({ persistDir: ".data", port: GUEST_PORT });
console.log(`Guest menu only (no API, no database): ${guest.url}/m/<token>`);
