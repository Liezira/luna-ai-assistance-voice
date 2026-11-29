import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import apiApp from "./app.js";

const root = new Hono();
root.route("/", apiApp);
root.use("/*", serveStatic({ root: "./public" }));

const port = Number(process.env.PORT || 3000);
serve({ fetch: root.fetch, port }, () => {
  console.log(`Luna + Codi (Local Dev) aktif di http://localhost:${port}`);
});
