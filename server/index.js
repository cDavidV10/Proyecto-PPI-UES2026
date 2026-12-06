import express, { json, static as static_ } from "express";
import { PORT } from "./config.js";
import { pool } from "./database.js";
import { mensajeria } from "../routes/mensajeria.js";

const app = express();
app.locals.db = pool;

app.use(json());
app.use(express.urlencoded({ extended: true }));
app.use(static_(process.cwd() + "/client"));
app.use("/", mensajeria);

app.listen(PORT, () => {
  console.log(`Server running in port ${PORT}`);
});
