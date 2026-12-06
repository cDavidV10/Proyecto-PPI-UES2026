import { Router } from "express";
import { requireAuth } from "../server/session.js";

export const mensajeria = Router();

mensajeria.get("/", (req, res) => {
  return res.sendFile(process.cwd() + "/client/index.html");
});

mensajeria.get(["/bandeja", "/inbox.html"], requireAuth, (_req, res) => {
  return res.sendFile(process.cwd() + "/client/inbox.html");
});
