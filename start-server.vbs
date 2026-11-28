' Start the Task Board server with no console window.
' Used by the Windows scheduled task "Task Board" and by restart-server.bat.
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
shell.CurrentDirectory = fso.GetParentFolderName(WScript.ScriptFullName)
shell.Run "node server.js", 0, False
