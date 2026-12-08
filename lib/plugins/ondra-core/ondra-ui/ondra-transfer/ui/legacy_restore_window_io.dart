import 'dart:ffi';
import 'dart:io';

import 'package:ffi/ffi.dart';

import '../../../../../app/version.dart' show ondraAppName;

typedef _Visit = Int32 Function(IntPtr, IntPtr);
typedef _ReadText = Int32 Function(IntPtr, Pointer<Utf16>, Int32);
typedef _ReadTextDart = int Function(int, Pointer<Utf16>, int);

final _user32 = DynamicLibrary.open('user32.dll');
final _kernel32 = DynamicLibrary.open('kernel32.dll');
final _setError = _kernel32
    .lookupFunction<Void Function(Uint32), void Function(int)>(
      'SetLastError',
      isLeaf: true,
    );
final _lastError = _kernel32.lookupFunction<Uint32 Function(), int Function()>(
  'GetLastError',
  isLeaf: true,
);
final _enumWindows = _user32
    .lookupFunction<
      Int32 Function(Pointer<NativeFunction<_Visit>>, IntPtr),
      int Function(Pointer<NativeFunction<_Visit>>, int)
    >('EnumWindows');
final _className = _user32.lookupFunction<_ReadText, _ReadTextDart>(
  'GetClassNameW',
);
final _caption = _user32.lookupFunction<_ReadText, _ReadTextDart>(
  'GetWindowTextW',
);
final _windowThread = _user32
    .lookupFunction<
      Uint32 Function(IntPtr, Pointer<Uint32>),
      int Function(int, Pointer<Uint32>)
    >('GetWindowThreadProcessId');
final _getProp = _user32
    .lookupFunction<
      IntPtr Function(IntPtr, Pointer<Utf16>),
      int Function(int, Pointer<Utf16>)
    >('GetPropW');

// PROCESSENTRY32W from tlhelp32.h. The executable name is supplied by the
// system snapshot. Checking it does not require opening another user's files.
final class _ProcessEntry extends Struct {
  @Uint32()
  external int size;
  @Uint32()
  external int usage;
  @Uint32()
  external int processId;
  @UintPtr()
  external int heap;
  @Uint32()
  external int moduleId;
  @Uint32()
  external int threads;
  @Uint32()
  external int parentId;
  @Int32()
  external int priority;
  @Uint32()
  external int flags;
  @Array(260)
  external Array<Uint16> filename;

  bool get isOfficialRunner {
    const expected = 'ondra.exe';
    if (filename[expected.length] != 0) return false;
    final name = String.fromCharCodes([
      for (var i = 0; i < expected.length; i++) filename[i],
    ]);
    return name.toLowerCase() == expected;
  }
}

typedef _Walk = Int32 Function(IntPtr, Pointer<_ProcessEntry>);
typedef _WalkDart = int Function(int, Pointer<_ProcessEntry>);
final _snapshot = _kernel32
    .lookupFunction<IntPtr Function(Uint32, Uint32), int Function(int, int)>(
      'CreateToolhelp32Snapshot',
    );
final _first = _kernel32.lookupFunction<_Walk, _WalkDart>(
  'Process32FirstW',
  isLeaf: true,
);
final _next = _kernel32.lookupFunction<_Walk, _WalkDart>(
  'Process32NextW',
  isLeaf: true,
);
final _enumProcesses = _kernel32
    .lookupFunction<
      Int32 Function(Pointer<Uint32>, Uint32, Pointer<Uint32>),
      int Function(Pointer<Uint32>, int, Pointer<Uint32>)
    >('K32EnumProcesses');
final _openEvent = _kernel32
    .lookupFunction<
      IntPtr Function(Uint32, Int32, Pointer<Utf16>),
      int Function(int, int, Pointer<Utf16>)
    >('OpenEventW');
final _close = _kernel32
    .lookupFunction<Int32 Function(IntPtr), int Function(int)>('CloseHandle');

const _unknownWindow = '另一个空谷正在运行，无法确认是否共用资料。请先关闭另一个空谷，再重试还原。';
const _checkFailed = '暂时无法检查其他空谷窗口，请稍后重试还原。';

// K32EnumProcesses returns the byte count together with success. A full
// buffer may be truncated even on success, so grow it before accepting it.
Set<int> _runningPids(Arena arena) {
  final bytes = arena<Uint32>();
  for (var capacity = 1024; capacity <= 0xffffffff ~/ 4; capacity *= 2) {
    final ids = arena<Uint32>(capacity);
    final size = capacity * sizeOf<Uint32>();
    if (_enumProcesses(ids, size, bytes) == 0 ||
        bytes.value == 0 ||
        bytes.value > size ||
        bytes.value % sizeOf<Uint32>() != 0) {
      throw const FormatException(_checkFailed);
    }
    if (bytes.value < size) {
      final result = ids.asTypedList(bytes.value ~/ sizeOf<Uint32>()).toSet();
      if (!result.contains(pid)) throw const FormatException(_checkFailed);
      return result;
    }
  }
  throw const FormatException(_checkFailed);
}

void _checkProcessNames(Arena arena, Set<int> registered, Set<int> checked) {
  final processes = _snapshot(0x00000002, 0); // TH32CS_SNAPPROCESS
  if (processes == -1) throw const FormatException(_checkFailed);
  try {
    final entry = arena<_ProcessEntry>()..ref.size = sizeOf<_ProcessEntry>();
    var found = _first(processes, entry);
    if (found == 0) throw const FormatException(_checkFailed);
    while (found != 0) {
      final process = entry.ref;
      if (process.processId == 0 || process.filename[0] != 0) {
        checked.add(process.processId);
      }
      if (process.processId != pid &&
          !registered.contains(process.processId) &&
          process.isOfficialRunner) {
        final name =
            'Global\\cn.ondra.ProfileWindowGate.v1.${process.processId}';
        final handle = _openEvent(
          0x00100000,
          0,
          name.toNativeUtf16(allocator: arena),
        );
        if (handle == 0) throw const FormatException(_unknownWindow);
        _close(handle);
      }
      found = _next(processes, entry);
    }
  } finally {
    _close(processes);
  }
}

void _checkOtherDesktops(Arena arena, Set<int> registered) {
  final checked = <int>{};
  _checkProcessNames(arena, registered, checked);
  // The complete, system-wide census certifies that every current PID had an
  // image name checked, even when the last Toolhelp read returned zero.
  final missing = _runningPids(arena)..removeAll(checked);
  if (missing.isEmpty) return;
  // A process can start between the two snapshots. Look up its name; a PID
  // that has since exited can no longer hold the profile open.
  _checkProcessNames(arena, registered, checked);
  missing.removeAll(checked);
  if (missing.isNotEmpty && _runningPids(arena).any(missing.contains)) {
    throw const FormatException(_checkFailed);
  }
}

/// Legacy runners never entered profile locks. Their public top-level window
/// identifies the product, but cannot tell us which shell or kernel they use.
Future<void> checkLegacyRestoreWindows() async {
  if (Platform.isMacOS) {
    final result = await Process.run('/bin/ps', ['-axo', 'pid=,comm=']);
    if (result.exitCode != 0) throw const FormatException(_checkFailed);
    final names = RegExp(
      r'/(?:Ondra|空谷(?: Ondra)?)\.app/Contents/MacOS/[^/]+$',
      caseSensitive: false,
    );
    for (final line in (result.stdout as String).split('\n')) {
      final match = RegExp(r'^\s*(\d+)\s+(.+)$').firstMatch(line);
      if (match != null &&
          int.parse(match[1]!) != pid &&
          names.hasMatch(match[2]!)) {
        throw const FormatException(_unknownWindow);
      }
    }
  }
  if (!Platform.isWindows) return;
  using((arena) {
    const runnerClass = 'FLUTTER_RUNNER_WIN32_WINDOW';
    const capacity = 256;
    final buffer = arena<Uint16>(capacity).cast<Utf16>();
    final owner = arena<Uint32>();
    final marker = 'cn.ondra.ProfileWindowGate.v1'.toNativeUtf16(
      allocator: arena,
    );
    bool matches(_ReadTextDart read, int window, String value) =>
        read(window, buffer, capacity) == value.length &&
        buffer.toDartString(length: value.length) == value;

    var legacy = false;
    var visited = false;
    final registered = <int>{};
    final visit = NativeCallable<_Visit>.isolateLocal((int window, int _) {
      visited = true;
      if (!matches(_className, window, runnerClass) ||
          _windowThread(window, owner) == 0 ||
          owner.value == pid ||
          !matches(_caption, window, ondraAppName)) {
        return 1;
      }
      if (_getProp(window, marker) != 0) {
        registered.add(owner.value);
        return 1;
      }
      legacy = true;
      return 0;
    }, exceptionalReturn: 0);
    try {
      // EnumWindows includes minimized and hidden top-level windows.
      final enumerate = _enumWindows;
      final lastError = _lastError;
      _setError(0);
      if (enumerate(visit.nativeFunction, 0) == 0) {
        if (legacy) {
          throw const FormatException(
            '另一个旧版空谷窗口正在运行，无法确认是否共用资料。请先关闭旧版空谷，再重试还原。',
          );
        }
        // Windows also returns zero, without setting an error, on an empty desktop.
        if (visited || lastError() != 0) {
          throw const FormatException(_checkFailed);
        }
      }
      _checkOtherDesktops(arena, registered);
    } finally {
      visit.close();
    }
  });
}
