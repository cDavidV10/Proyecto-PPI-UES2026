import { Router } from "express";

export const mensajeria = Router();

mensajeria.get("/", (req, res) => {
  return res.sendFile(process.cwd() + "/client/index.html");
});
