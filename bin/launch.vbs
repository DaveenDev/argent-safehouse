' Runs the launcher with no console window (style 0). Repo path comes from this script's own folder.
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
here = fso.GetParentFolderName(WScript.ScriptFullName)
sh.CurrentDirectory = fso.GetParentFolderName(here)
sh.Run "node """ & here & "\launch.mjs""", 0, False
