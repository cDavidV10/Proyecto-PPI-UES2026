import { Router } from "express";
import { requireAuth } from "../server/session.js";

export const mensajeria = Router();

mensajeria.get("/", (req, res) => {
  return res.sendFile(process.cwd() + "/client/index.html");
});

mensajeria.get(["/bandeja", "/inbox.html", "/salida", "/buscar"], requireAuth, (_req, res) => {
  return res.sendFile(process.cwd() + "/client/inbox.html");
});

mensajeria.get("/contactos", requireAuth, (_req, res) => {
  return res.sendFile(process.cwd() + "/client/contacts.html");
});

mensajeria.get("/grupos", requireAuth, (_req, res) => {
  return res.sendFile(process.cwd() + "/client/groups.html");
});

mensajeria.get("/chat", requireAuth, (_req, res) => {
  return res.sendFile(process.cwd() + "/client/chat.html");
});

mensajeria.get(["/perfil", "/profile.html"], requireAuth, (_req, res) => {
  return res.sendFile(process.cwd() + "/client/profile.html");
});

mensajeria.get(["/admin", "/admin.html"], requireAuth, (req, res) => {
  if (req.authenticatedUser.role !== "ADMINISTRADOR") return res.redirect(303, "/bandeja");
  return res.sendFile(process.cwd() + "/client/admin.html");
});

mensajeria.get("/mensajes/:id", requireAuth, (_req, res) => {
  return res.sendFile(process.cwd() + "/client/message.html");
});
