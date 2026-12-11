import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { campusIdentityFromApiUser, localRoleForCampus } from "../server/campus-identity.js";

describe("roles Campus para aprovisionamiento JIT", () => {
  it("mapea roles institucionales a roles locales sin elevar privilegios", () => {
    assert.equal(localRoleForCampus({ roles: ["DOCENTE"] }), "DOCENTE");
    assert.equal(localRoleForCampus({ roles: ["ESTUDIANTE"] }), "ESTUDIANTE");
    assert.equal(localRoleForCampus({ roles: ["EGRESADO"] }), "ESTUDIANTE");
    assert.equal(localRoleForCampus({ roles: ["EMPLEADO"] }), "EMPLEADO");
    assert.equal(localRoleForCampus({ roles: ["ADMIN"] }), "EMPLEADO");
    assert.equal(localRoleForCampus({ roles: ["VICEDECANO"] }), "EMPLEADO");
    assert.equal(localRoleForCampus({ roles: ["DIRECTOR_ESCUELA"] }), "EMPLEADO");
    assert.equal(localRoleForCampus({ roles: ["JEFE_DEPARTAMENTO"] }), "EMPLEADO");
  });

  it("permite rol propio de otra aplicación sin conceder ADMINISTRADOR", () => {
    assert.equal(localRoleForCampus({ roles: ["G08_ADMIN_SISTEMA"] }), "EMPLEADO");
    assert.equal(localRoleForCampus({ roles: ["G04_BIBLIOTECARIO"] }), "EMPLEADO");
  });

  it("rechaza perfiles sin roles reconocibles", () => {
    assert.equal(localRoleForCampus({ roles: [] }), null);
    assert.equal(localRoleForCampus({ roles: ["ROL_DESCONOCIDO"] }), null);
  });
});


describe("login propio validado por la API de Campus", () => {
  it("construye la misma identidad issuer + sub y conserva los roles", () => {
    const identity = campusIdentityFromApiUser({
      idpId: "01a26134-1562-7ed9-8094-9358f5225170",
      externalId: "CE24001",
      email: "estudiante@ues.edu.sv",
      name: "Estudiante de prueba",
      roles: ["ESTUDIANTE", "G04_BIBLIOTECARIO"],
    }, "https://campus.example.edu", "G07_ADMIN_MENSAJERIA");

    assert.equal(identity.issuer, "https://campus.example.edu");
    assert.equal(identity.sub, "01a26134-1562-7ed9-8094-9358f5225170");
    assert.equal(identity.carnet, "CE24001");
    assert.deepEqual(identity.roles, ["ESTUDIANTE", "G04_BIBLIOTECARIO"]);
    assert.equal(identity.admin, false);
    assert.equal(identity.emailVerificationDenied, false);
  });

  it("solo concede administrador con el rol exacto de Mensajería", () => {
    const identity = campusIdentityFromApiUser({
      idpId: "01a26134-1562-7ed9-8094-9358f5225170",
      email: "admin@ues.edu.sv",
      roles: ["ADMIN", "G07_ADMIN_MENSAJERIA"],
    }, "https://campus.example.edu");
    assert.equal(identity.admin, true);
  });
});
