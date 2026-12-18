// Stamps the FaceCast icon and version info into the Windows .exe without Wine (pure JS).
// Used only when building the installer on Linux; on Windows electron-builder does this itself.
import fs from 'node:fs';
import * as ResEdit from 'resedit';
import * as PELibrary from 'pe-library';

const [exePath, icoPath, version] = process.argv.slice(2);
const data = fs.readFileSync(exePath);
const exe = PELibrary.NtExecutable.from(data, { ignoreCert: true });
const res = PELibrary.NtExecutableResource.from(exe);

const iconFile = ResEdit.Data.IconFile.from(fs.readFileSync(icoPath));
const groups = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries);
const groupId = groups.length ? groups[0].id : 1;
const lang = groups.length ? groups[0].lang : 1033;
ResEdit.Resource.IconGroupEntry.replaceIconsForResource(res.entries, groupId, lang, iconFile.icons.map(i => i.data));

const vis = ResEdit.Resource.VersionInfo.fromEntries(res.entries);
const vi = vis.length ? vis[0] : ResEdit.Resource.VersionInfo.createEmpty();
const [a, b, c] = version.split('.').map(Number);
vi.setFileVersion(a, b, c, 0, 1033);
vi.setProductVersion(a, b, c, 0, 1033);
vi.setStringValues({ lang: 1033, codepage: 1200 }, {
  FileDescription: 'FaceCast Recorder',
  ProductName: 'FaceCast Recorder',
  CompanyName: 'Cogntix',
  OriginalFilename: 'FaceCast Recorder.exe',
  InternalName: 'FaceCast Recorder',
  LegalCopyright: 'Cogntix · cogntix.com',
  FileVersion: version,
  ProductVersion: version
});
vi.outputToResourceEntries(res.entries);
res.outputResource(exe);
fs.writeFileSync(exePath, Buffer.from(exe.generate()));
console.log('Patched icon and version info:', exePath);
