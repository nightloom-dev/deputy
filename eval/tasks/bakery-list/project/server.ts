import { createApp } from "./app.ts";
import { openPool } from "./db.ts";

const port = Number(process.env.PORT || 3000);
createApp(openPool(), 2000).listen(port, () => console.log(`orders: http://localhost:${port}/`));
