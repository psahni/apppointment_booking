import { getDatabase } from "@/db/server";
import { createCronNotificationsHandler } from "@/modules/notifications/cron-http";
import { runDueNotifications } from "@/modules/notifications/dispatch";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const handle = createCronNotificationsHandler(() => runDueNotifications(() => getDatabase().db));

export const GET = handle;
export const POST = handle;
