# Prints JSON for a process and all its descendants: pid, name, working set and private bytes.
param([Parameter(Mandatory)][int]$RootPid)
$all = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, Name, WorkingSetSize, PrivatePageCount
$ids = New-Object System.Collections.Generic.List[int]
$ids.Add($RootPid)
$i = 0
while ($i -lt $ids.Count) {
  $p = $ids[$i]
  foreach ($c in $all | Where-Object { $_.ParentProcessId -eq $p }) { if (-not $ids.Contains([int]$c.ProcessId)) { $ids.Add([int]$c.ProcessId) } }
  $i++
}
$all | Where-Object { $ids.Contains([int]$_.ProcessId) } |
  Select-Object @{n='pid';e={$_.ProcessId}}, @{n='name';e={$_.Name}}, @{n='ws';e={[int64]$_.WorkingSetSize}}, @{n='priv';e={[int64]$_.PrivatePageCount}} |
  ConvertTo-Json -Compress
