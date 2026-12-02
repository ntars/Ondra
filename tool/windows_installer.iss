; 空谷 Ondra · Windows 安装程序（Inno Setup 6）
;
; 为什么要有它：zip 包对普通用户不友好——解压到哪、双击哪个 exe、
; 卸载时怎么清干净，每一步都能劝退人。exe 把这些变成「下一步、下一步、完成」。
;
; 打包对象是 `flutter build windows --release` 的整个 Release 目录，不是单个 exe：
; 少一个 dll 双击就起不来，少 runtime/ 就连不上内核。
;
; 由 .github/workflows/release.yml 的 Inno Setup 步骤调用，通过 /D 传版本号：
;   iscc /DAppVersion=1.0.0 /O<输出目录> tool/windows_installer.iss

#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif

#define AppName "空谷 Ondra"
#define AppShortName "Ondra"
#define AppExeName "ondra.exe"
#define AppPublisher "空谷"
#define SourceDir "..\build\windows\x64\runner\Release"

[Setup]
AppId={{8F3A2C71-5D94-4E0B-9A16-7C2B5E4D1F08}
AppName={#AppName}
AppVersion={#AppVersion}
AppVerName={#AppName} {#AppVersion}
AppPublisher={#AppPublisher}
DefaultDirName={autopf}\{#AppShortName}
DefaultGroupName={#AppName}
; 不允许用户改安装路径：runtime/ 里的 junction 与相对路径是按安装根算的，
; 装到带空格或非 ASCII 的路径上，内核启动会找不到自己的 node.exe。
DisableDirPage=yes
; 每用户安装，不需要管理员权限——要求提权会让一部分人直接放弃。
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog
OutputBaseFilename=Ondra-{#AppVersion}-windows-x64-setup
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
UninstallDisplayName={#AppName}
UninstallDisplayIcon={app}\{#AppExeName}
; 装完不自动启动：首次启动要装配内核，静默拉起会让用户以为卡住了。
DisableReadyPage=no

[Languages]
Name: "chinese"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "创建桌面快捷方式"; GroupDescription: "附加任务："; Flags: unchecked
Name: "quicklaunchicon"; Description: "创建快速启动栏图标"; GroupDescription: "附加任务："; Flags: unchecked; OnlyBelowVersion: 6,1

[Files]
; recursesubdirs 必须开：runtime/、data/ 整个子树都要带上。
Source: "{#SourceDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\{#AppName}"; Filename: "{app}\{#AppExeName}"
Name: "{group}\卸载 {#AppName}"; Filename: "{uninstallexe}"
Name: "{autodesktop}\{#AppName}"; Filename: "{app}\{#AppExeName}"; Tasks: desktopicon
Name: "{userappdata}\Microsoft\Internet Explorer\Quick Launch\{#AppName}"; Filename: "{app}\{#AppExeName}"; Tasks: quicklaunchicon

[Run]
Filename: "{app}\{#AppExeName}"; Description: "启动 {#AppName}"; Flags: nowait postinstall skipifsilent

[UninstallDelete]
; 用户数据不在这里：记忆库在 %USERPROFILE%\.ondra，卸载不该删掉她的记忆。
; 只清安装目录里运行时生成的产物。
Type: filesandordirs; Name: "{app}\runtime"
Type: filesandordirs; Name: "{app}\data"
Type: dirifempty; Name: "{app}"