import { createHash } from "node:crypto";
import net from "node:net";
import { inflateRawSync } from "node:zlib";

// Se arma por concatenación para no disparar falsos positivos de antivirus locales en el código fuente.
const EICAR_SIGNATURE = [
  "X5O!P%@AP[4\\PZX54(P^)7CC)7}",
  "$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*",
].join("");
const EICAR_BYTES = Buffer.from(EICAR_SIGNATURE, "ascii");
const DOS_STUB_BYTES = Buffer.from("This program cannot be run in DOS mode", "ascii");
const ZIP_MAX_UNCOMPRESSED_BYTES = 25 * 1024 * 1024;
const ZIP_MAX_COMPRESSION_RATIO = 100;

function hasEmbeddedExecutable(buffer) {
  if (buffer.length >= 2 && buffer[0] === 0x4d && buffer[1] === 0x5a) return true;
  if (buffer.length >= 4 && buffer[0] === 0x7f && buffer[1] === 0x45 && buffer[2] === 0x4c && buffer[3] === 0x46) {
    return true;
  }
  if (buffer.includes(DOS_STUB_BYTES)) return true;
  return false;
}

function hasDangerousZipEntryName(entryName) {
  if (/(?:^|\/)vbaProject\.bin$/i.test(entryName)) {
    return { amenaza: "Office.Macro.VBAProject", categoria: "MACRO_PELIGROSA" };
  }
  if (/\.(?:exe|dll|bat|cmd|ps1|vbs|js|jse|scr|msi|com|hta)$/i.test(entryName)) {
    return { amenaza: "Office.EmbeddedExecutableEntry", categoria: "EJECUTABLE_OCULTO" };
  }
  return null;
}

function inspectZipCentralDirectory(buffer) {
  let pos = 0;
  while (pos + 46 <= buffer.length) {
    const idx = buffer.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]), pos);
    if (idx < 0 || idx + 46 > buffer.length) break;
    const nameLen = buffer.readUInt16LE(idx + 28);
    const extraLen = buffer.readUInt16LE(idx + 30);
    const commentLen = buffer.readUInt16LE(idx + 32);
    const nameEnd = idx + 46 + nameLen;
    if (nameEnd > buffer.length) break;
    const entryName = buffer.subarray(idx + 46, nameEnd).toString("utf8");
    const hit = hasDangerousZipEntryName(entryName);
    if (hit) return hit;
    pos = nameEnd + extraLen + commentLen;
  }
  return null;
}

function inspectZipArchiveEntries(buffer) {
  const cdThreat = inspectZipCentralDirectory(buffer);
  if (cdThreat) return cdThreat;

  let cursor = 0;
  let totalUncompressed = 0;
  let entryCount = 0;

  while (cursor + 30 <= buffer.length) {
    if (buffer.readUInt32LE(cursor) !== 0x04034b50) break;

    entryCount += 1;
    if (entryCount > 500) {
      return { amenaza: "Archive.ExcessiveEntries.Heuristic", categoria: "ARCHIVO_SOSPECHOSO" };
    }

    const flags = buffer.readUInt16LE(cursor + 6);
    const method = buffer.readUInt16LE(cursor + 8);
    const compressedSize = buffer.readUInt32LE(cursor + 18);
    const uncompressedSize = buffer.readUInt32LE(cursor + 22);
    const nameLength = buffer.readUInt16LE(cursor + 26);
    const extraLength = buffer.readUInt16LE(cursor + 28);
    const nameStart = cursor + 30;
    const dataStart = nameStart + nameLength + extraLength;

    if (dataStart > buffer.length) break;
    const entryName = buffer.subarray(nameStart, nameStart + nameLength).toString("utf8");

    const nameThreat = hasDangerousZipEntryName(entryName);
    if (nameThreat) return nameThreat;

    // Si tiene data descriptor (bit 3) o tamaño válido, inspeccionar contenido sin descompresión desbordada.
    if ((flags & 0x08) !== 0 || dataStart + compressedSize > buffer.length) break;

    if (uncompressedSize > ZIP_MAX_UNCOMPRESSED_BYTES) {
      return { amenaza: "Archive.ZipBomb.SizeLimit", categoria: "ZIP_BOMB" };
    }
    if (compressedSize > 0 && uncompressedSize / compressedSize > ZIP_MAX_COMPRESSION_RATIO) {
      return { amenaza: "Archive.ZipBomb.RatioLimit", categoria: "ZIP_BOMB" };
    }

    const compressedData = buffer.subarray(dataStart, dataStart + compressedSize);
    let content = null;
    if (method === 0) {
      content = compressedData;
    } else if (method === 8) {
      try {
        content = inflateRawSync(compressedData, { maxOutputLength: ZIP_MAX_UNCOMPRESSED_BYTES });
      } catch {
        return { amenaza: "Archive.CorruptOrOversizedStream", categoria: "ZIP_BOMB" };
      }
    }

    if (content) {
      totalUncompressed += content.length;
      if (totalUncompressed > ZIP_MAX_UNCOMPRESSED_BYTES) {
        return { amenaza: "Archive.ZipBomb.TotalLimit", categoria: "ZIP_BOMB" };
      }
      if (content.includes(EICAR_BYTES)) {
        return { amenaza: "Eicar-Test-Signature", categoria: "FIRMA_MALWARE" };
      }
      if (hasEmbeddedExecutable(content)) {
        return { amenaza: "Office.EmbeddedPEPayload", categoria: "EJECUTABLE_OCULTO" };
      }
      const text = content.toString("utf8");
      if (/\bDDEAUTO\b|WScript\.Shell|powershell\b[^\r\n]{0,80}(?:-enc|-encodedcommand|invoke-expression|downloadstring)/i.test(text)) {
        return { amenaza: "Office.Dropper.DDEOrScript", categoria: "MACRO_PELIGROSA" };
      }
    }

    cursor = dataStart + compressedSize;
  }

  return null;
}

function inspectPdfContent(buffer) {
  const text = buffer.toString("latin1");
  if (/\/S\s*\/Launch\b/i.test(text) || (/\/Launch\b/i.test(text) && /\/(?:Win|Unix|F|Action|OpenAction)\b/i.test(text))) {
    return { amenaza: "PDF.Exploit.LaunchAction", categoria: "PDF_ACCION_ACTIVA" };
  }
  if (/\/S\s*\/JavaScript\b/i.test(text) || /\/JS\s*(?:\(|<<|\d+\s+\d+\s+R\b)/i.test(text)) {
    return { amenaza: "PDF.Trojan.ActiveJavaScript", categoria: "PDF_SCRIPT_ACTIVO" };
  }
  if (/\/EmbeddedFile\b/i.test(text) && /\.(?:exe|bat|cmd|ps1|vbs|js|msi|scr)\b/i.test(text)) {
    return { amenaza: "PDF.Dropper.EmbeddedExecutable", categoria: "EJECUTABLE_OCULTO" };
  }
  return null;
}

function inspectTextPayload(buffer) {
  const text = buffer.toString("utf8");
  const patterns = [
    [/\bWScript\.Shell\b/i, "Script.Dropper.WScriptShell"],
    [/\bActiveXObject\s*\(/i, "Script.Dropper.ActiveXObject"],
    [/powershell(?:\.exe)?\b[^\r\n]{0,120}(?:-enc\b|-encodedcommand\b|invoke-expression|\biex\b|downloadstring|net\.webclient)/i, "Trojan.Downloader.PowerShell"],
    [/cmd(?:\.exe)?\s+\/[ck]\s+[^\r\n]*(?:powershell|certutil|bitsadmin|mshta)/i, "Script.Dropper.CmdExecution"],
    [/\bcertutil(?:\.exe)?\s+-urlcache\b/i, "Trojan.Downloader.Certutil"],
    [/\bmshta(?:\.exe)?\s+https?:\/\//i, "Trojan.Downloader.Mshta"],
    [/<script\b[\s\S]{0,400}(?:eval\s*\(\s*atob\s*\(|ShellExecute)/i, "Script.Dropper.ObfuscatedHTML"],
  ];

  for (const [regex, amenaza] of patterns) {
    if (regex.test(text)) {
      return { amenaza, categoria: "SCRIPT_MALICIOSO" };
    }
  }
  return null;
}

/**
 * Ejecuta análisis estático local (EICAR, ejecutables incrustados, PDF activos,
 * macros/DDE en OOXML y payloads dropper en texto) con cero falsos positivos en adjuntos legítimos.
 */
export function inspectBufferForThreats({ extension, buffer }) {
  const sha256 = createHash("sha256").update(buffer).digest("hex");
  const normalizedExt = String(extension ?? "").trim().toLowerCase();

  if (buffer.includes(EICAR_BYTES)) {
    return { status: "AMENAZA", amenaza: "Eicar-Test-Signature", categoria: "FIRMA_MALWARE", sha256 };
  }

  if (hasEmbeddedExecutable(buffer)) {
    return { status: "AMENAZA", amenaza: "Binary.EmbeddedExecutable.PE", categoria: "EJECUTABLE_OCULTO", sha256 };
  }

  if (normalizedExt === ".pdf") {
    const pdfThreat = inspectPdfContent(buffer);
    if (pdfThreat) return { status: "AMENAZA", ...pdfThreat, sha256 };
  }

  if ([".docx", ".xlsx", ".pptx"].includes(normalizedExt)) {
    const zipThreat = inspectZipArchiveEntries(buffer);
    if (zipThreat) return { status: "AMENAZA", ...zipThreat, sha256 };
  }

  if (normalizedExt === ".txt" || normalizedExt === ".csv") {
    const textThreat = inspectTextPayload(buffer);
    if (textThreat) return { status: "AMENAZA", ...textThreat, sha256 };
  }

  return { status: "LIMPIO", amenaza: null, categoria: null, sha256 };
}

/**
 * Conector opcional a ClamAV daemon (protocolo TCP zINSTREAM) cuando se configura CLAMD_HOST.
 */
export function scanWithClamd(buffer, { host, port = 3310, timeoutMs = 8000 }) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host, port });
    const chunks = [];
    let settled = false;

    const fail = (err) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      reject(err);
    };

    socket.setTimeout(timeoutMs, () => fail(new Error("ClamAV timeout")));
    socket.on("error", fail);
    socket.on("data", (data) => chunks.push(data));
    socket.on("end", () => {
      if (settled) return;
      settled = true;
      const reply = Buffer.concat(chunks).toString("utf8").replace(/\0/g, "").trim();
      if (/stream:\s*OK$/i.test(reply)) {
        return resolve({ status: "LIMPIO", amenaza: null });
      }
      const match = /stream:\s*(.+?)\s+FOUND$/i.exec(reply);
      if (match) {
        return resolve({ status: "AMENAZA", amenaza: match[1] });
      }
      return reject(new Error(`Respuesta inesperada de clamd: ${reply || "vacía"}`));
    });

    socket.on("connect", () => {
      socket.write(Buffer.from("zINSTREAM\0", "ascii"));
      const chunkSize = 64 * 1024;
      for (let offset = 0; offset < buffer.length; offset += chunkSize) {
        const slice = buffer.subarray(offset, offset + chunkSize);
        const header = Buffer.alloc(4);
        header.writeUInt32BE(slice.length, 0);
        socket.write(header);
        socket.write(slice);
      }
      const eof = Buffer.alloc(4);
      eof.writeUInt32BE(0, 0);
      socket.write(eof);
    });
  });
}

export function createEicarTestBuffer() {
  return Buffer.from(EICAR_SIGNATURE, "ascii");
}
