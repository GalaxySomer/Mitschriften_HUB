// Nach dem ersten electron-builder-Lauf: Symbol und Versionsinfo in die exe schreiben, dann mit --prepackaged dist/win-unpacked neu verpacken
const ResEdit = require("resedit"), PE = require("pe-library"), fs = require("fs");
const exePath = "dist/win-unpacked/HUB.exe";
const exe = PE.NtExecutable.from(fs.readFileSync(exePath), { ignoreCert: true });
const res = PE.NtExecutableResource.from(exe);
const ico = ResEdit.Data.IconFile.from(fs.readFileSync("dist/.icon-ico/icon.ico"));
const groups = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries);
const gid = groups.length ? groups[0].id : 1, lang = groups.length ? groups[0].lang : 1033;
ResEdit.Resource.IconGroupEntry.replaceIconsForResource(res.entries, gid, lang, ico.icons.map(i => i.data));
const vi = ResEdit.Resource.VersionInfo.fromEntries(res.entries)[0];
if (vi) {
  vi.setStringValues({ lang: 1033, codepage: 1200 }, { FileDescription: "HUB", ProductName: "HUB", CompanyName: "HUB", OriginalFilename: "HUB.exe", InternalName: "HUB", LegalCopyright: "" });
  vi.setFileVersion(2, 13, 0, 0); vi.setProductVersion(2, 13, 0, 0);
  vi.outputToResourceEntries(res.entries);
}
res.outputResource(exe);
fs.writeFileSync(exePath, Buffer.from(exe.generate()));
console.log("icon + version set, groups:", groups.length);
