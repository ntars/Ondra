/// Data directories shared by Settings export and whole-directory restore.
const fullExportTrees = ['user', 'sessions', 'dsh/sessions', 'personas', 'storages'];
const fullExportFiles = ['prefs.json', 'models.json', 'avatar.png', 'browser-sites.json'];
const fullExportEntries = [...fullExportTrees, ...fullExportFiles];
