' Double-click this to start Sticky Notes with no console window.
Option Explicit

Dim sh, fso, base, exe
Set sh  = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")

base = fso.GetParentFolderName(WScript.ScriptFullName)
exe  = base & "\node_modules\electron\dist\electron.exe"

' VS Code / some terminals export this; it would make Electron boot as plain Node.
sh.Environment("Process").Item("ELECTRON_RUN_AS_NODE") = ""

If Not fso.FileExists(exe) Then
  MsgBox "Electron is missing. Open a terminal in:" & vbCrLf & base & vbCrLf & vbCrLf & _
         "and run:  npm install", vbExclamation, "Sticky Notes"
  WScript.Quit 1
End If

sh.Run """" & exe & """ """ & base & """", 0, False
