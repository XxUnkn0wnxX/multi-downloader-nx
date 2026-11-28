param(
	[Parameter(Mandatory = $true)]
	[string]$ArchivePath
)

$ErrorActionPreference = 'Stop'
$id = [guid]::NewGuid().ToString('N')
$imagePath = Join-Path $env:RUNNER_TEMP "anidl-exfat-$id.vhd"
$diskpartPath = Join-Path $env:RUNNER_TEMP "anidl-exfat-$id.txt"

try {
	if (Test-Path -LiteralPath $imagePath) { throw 'Refusing to reuse an existing VHD path.' }
	@"
create vdisk file="$imagePath" maximum=4096 type=expandable
select vdisk file="$imagePath"
attach vdisk
exit
"@ | Set-Content -LiteralPath $diskpartPath -Encoding ascii

	& "$env:SystemRoot\System32\diskpart.exe" /s $diskpartPath | Out-Host
	if ($LASTEXITCODE -ne 0) { throw "DiskPart could not create and attach the temporary test VHD (exit $LASTEXITCODE)." }

	$image = Get-DiskImage -ImagePath $imagePath
	if (-not $image.Attached) { throw 'The temporary test VHD did not attach.' }
	if ([string]$image.DevicePath -notmatch '^\\\\\.\\PhysicalDrive(?<number>\d+)$') { throw 'The attached test image did not expose one physical-drive device path.' }
	$imageDiskNumber = [uint32]$Matches['number']
	$disks = @($image | Get-Disk)
	if ($disks.Count -ne 1) { throw "Expected one disk for the temporary VHD; found $($disks.Count)." }
	$disk = $disks[0]
	if ($disk.Number -ne $imageDiskNumber -or $disk.IsBoot -or $disk.IsSystem) { throw 'The attached image did not resolve to its expected file-backed virtual data disk.' }
	if ($disk.PartitionStyle -ne 'RAW' -or $disk.Size -lt 3GB -or $disk.Size -gt 4GB) { throw 'Expected a new, empty test VHD.' }

	$initialized = Initialize-Disk -InputObject $disk -PartitionStyle MBR -PassThru
	$partition = New-Partition -InputObject $initialized -UseMaximumSize -AssignDriveLetter
	Format-Volume -Partition $partition -FileSystem exFAT -NewFileSystemLabel 'ANIDLTEST' -Confirm:$false -Force | Out-Null
	$volume = Get-Volume -Partition $partition
	if ($volume.FileSystem -ne 'exFAT' -or -not $partition.DriveLetter) { throw 'The temporary VHD did not format as exFAT with a drive letter.' }
	$volumeRoot = "$($partition.DriveLetter):\"
	Write-Host "Running packaged sign-in checks on verified exFAT volume $volumeRoot."

	& node .github/scripts/test-windows-signin.cjs $ArchivePath $volumeRoot
	if ($LASTEXITCODE -ne 0) { throw "Windows sign-in smoke failed on the exFAT volume (exit $LASTEXITCODE)." }
} catch {
	Write-Error "Could not complete the isolated exFAT sign-in fixture: $($_.Exception.Message)"
	throw
} finally {
	if (Test-Path -LiteralPath $diskpartPath) { Remove-Item -LiteralPath $diskpartPath -Force -ErrorAction SilentlyContinue }
	try { Dismount-DiskImage -ImagePath $imagePath -ErrorAction SilentlyContinue | Out-Null } catch { }
	if (Test-Path -LiteralPath $imagePath) { Remove-Item -LiteralPath $imagePath -Force -ErrorAction SilentlyContinue }
}
