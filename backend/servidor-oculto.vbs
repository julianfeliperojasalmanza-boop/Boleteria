' Enciende el servidor de Puerta (http://localhost:4000) sin abrir ninguna ventana.
' Si ya hay uno encendido, el nuevo se cierra solo (puerto ocupado). Registro: backenddataservidor.log
Option Explicit
Dim sh, fso, dir
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
sh.CurrentDirectory = dir
If Not fso.FolderExists(dir & "data") Then fso.CreateFolder dir & "data"
If Not fso.FileExists(dir & "datapuerta.db") Then sh.Run "cmd /c npm run seed >> dataservidor.log 2>&1", 0, True
sh.Run "cmd /c node --disable-warning=ExperimentalWarning srcindex.js >> dataservidor.log 2>&1", 0, False
