/// Data directories shared by Settings export and whole-directory restore.
const fullExportTrees = [
  'user',
  'sessions',
  'dsh/sessions',
  'personas',
  'storages',
];
const fullExportFiles = [
  'prefs.json',
  'models.json',
  'avatar.png',
  'browser-sites.json',
];
const fullExportEntries = [...fullExportTrees, ...fullExportFiles];

enum RestoreEdition { old, incoming }

class RestoreState {
  const RestoreState(
    this.message, {
    this.id,
    this.locations = const [],
    this.choices = const [],
    this.choosePersona = false,
    this.needsOwner = false,
    this.preferredPersona,
  });
  final String message;
  final bool choosePersona;
  final String? preferredPersona;
  final bool needsOwner;
  final String? id;
  final List<String> locations;
  final List<RestoreEdition> choices;
}
