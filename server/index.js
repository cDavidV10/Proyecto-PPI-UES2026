import express, { json, static as static_ } from "express";
import { PORT } from "./config.js";
import { pool } from "./database.js";
import { auth } from "../routes/auth.js";
import { mensajes } from "../routes/mensajes.js";
import { mensajeria } from "../routes/mensajeria.js";
import { notificaciones } from "../routes/notificaciones.js";

const app = express();
app.locals.db = pool;

app.use(json({ limit: "48kb" }));
app.use(express.urlencoded({ extended: true }));
app.use("/", mensajeria);
app.use("/api/v1/auth", auth);
app.use("/api/v1/mensajes", mensajes);
app.use("/api/v1/notificaciones", notificaciones);
app.use(static_(process.cwd() + "/client"));

app.listen(PORT, () => {
  console.log(`Server running in port ${PORT}`);
});
