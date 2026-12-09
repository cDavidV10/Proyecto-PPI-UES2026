<#
.SYNOPSIS
  Configura los puertos entrantes en Windows Firewall (HTTP, HTTPS, Redis e ICMP),
  verifica conflictos de puertos y asigna la IP fija de servidor (rango 2..99)
  con DNS y ruta 10.77.0.0/16 al adaptador VPN de SoftEther (HUB_GRUPO7).
  Ejecutar en PowerShell como Administrador.
#>
param(
  [int]$HttpPort = 80,
  [int]$HttpsPort = 9443,
  [int]$RedisPort = 6379,
  [switch]$SetStaticVpnIp,
  [string]$VpnAdapterName = "VPN - VPN Client",
  [string]$VpnIpAddress = "10.77.7.70",
  [string]$VpnSubnetMask = "255.255.255.0",
  [string]$VpnRouteGateway = "10.77.7.1",
  [string]$VpnDnsServer = "10.77.0.2"
)

$ErrorActionPreference = "Stop"

$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Write-Error "Debes ejecutar este script en PowerShell como Administrador."
  exit 1
}

Write-Host "=== 1. Verificando puertos TCP en uso ===" -ForegroundColor Cyan
foreach ($port in @($HttpPort, $HttpsPort, $RedisPort)) {
  $inUse = Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue
  if ($inUse) {
    $owners = $inUse | Select-Object -ExpandProperty OwningProcess -Unique | ForEach-Object {
      $proc = Get-Process -Id $_ -ErrorAction SilentlyContinue
      if ($proc) { "$($proc.ProcessName) (PID $_)" } else { "PID $_" }
    }
    Write-Warning "El puerto TCP $port está en uso por: $($owners -join ', '). Si no es Docker Desktop, detén ese servicio o cambia el puerto en .env."
  } else {
    Write-Host "Puerto TCP $port libre." -ForegroundColor Green
  }
}

Write-Host "`n=== 2. Configurando reglas entrantes en Firewall de Windows ===" -ForegroundColor Cyan
$tcpRules = @(
  @{ Name = "UES Mensajeria - Nginx HTTP ($HttpPort)"; Port = $HttpPort },
  @{ Name = "UES Mensajeria - Nginx HTTPS ($HttpsPort)"; Port = $HttpsPort },
  @{ Name = "UES Mensajeria - Redis ($RedisPort)"; Port = $RedisPort }
)

foreach ($rule in $tcpRules) {
  $existing = Get-NetFirewallRule -DisplayName $rule.Name -ErrorAction SilentlyContinue
  if ($existing) {
    Remove-NetFirewallRule -DisplayName $rule.Name
  }
  New-NetFirewallRule `
    -DisplayName $rule.Name `
    -Direction Inbound `
    -Action Allow `
    -Protocol TCP `
    -LocalPort $rule.Port `
    -Profile Any | Out-Null
  Write-Host "Regla TCP habilitada: $($rule.Name)" -ForegroundColor Green
}

$icmpRuleName = "UES Mensajeria - ICMPv4 Ping"
$existingIcmp = Get-NetFirewallRule -DisplayName $icmpRuleName -ErrorAction SilentlyContinue
if ($existingIcmp) {
  Remove-NetFirewallRule -DisplayName $icmpRuleName
}
New-NetFirewallRule `
  -DisplayName $icmpRuleName `
  -Direction Inbound `
  -Action Allow `
  -Protocol ICMPv4 `
  -IcmpType 8 `
  -Profile Any | Out-Null
Write-Host "Regla ICMPv4 habilitada: $icmpRuleName" -ForegroundColor Green

if ($SetStaticVpnIp) {
  Write-Host "`n=== 3. Configurando IP fija de servidor ($VpnIpAddress) en '$VpnAdapterName' ===" -ForegroundColor Cyan
  $adapter = Get-NetAdapter -Name $VpnAdapterName -ErrorAction SilentlyContinue
  if (-not $adapter) {
    $adapter = Get-NetAdapter -ErrorAction SilentlyContinue | Where-Object { $_.InterfaceDescription -eq $VpnAdapterName } | Select-Object -First 1
  }
  if (-not $adapter) {
    Write-Warning "No se encontró el adaptador '$VpnAdapterName'. Adaptadores disponibles:"
    Get-NetAdapter | Select-Object Name, Status, InterfaceDescription | Format-Table -AutoSize
  } else {
    $targetAlias = $adapter.Name
    $ifIndex = $adapter.ifIndex

    # Validar que el ultimo octeto este en el rango recomendado 2..99 para servidores
    $lastOctet = [int]($VpnIpAddress.Split(".")[-1])
    if ($lastOctet -lt 2 -or $lastOctet -gt 99) {
      Write-Warning "La IP $VpnIpAddress tiene ultimo octeto $lastOctet. El rango de servidores/balanceadores segun guia es 2..99 (100..253 es DHCP de clientes)."
    }

    # Sin Default Gateway para no desviar la salida a Internet por la VPN;
    # se asigna DNS interno del campus (10.77.0.2) y ruta persistente 10.77.0.0/16 -> 10.77.7.1.
    & netsh interface ip set address name="$targetAlias" static $VpnIpAddress $VpnSubnetMask none | Out-Null
    & netsh interface ip set dns name="$targetAlias" static $VpnDnsServer validate=no | Out-Null

    cmd /c "route -p delete 10.77.0.0 >nul 2>&1"
    cmd /c "route -p add 10.77.0.0 mask 255.255.0.0 $VpnRouteGateway metric 1 if $ifIndex" | Out-Null

    Write-Host "IP fija asignada: $VpnIpAddress ($VpnSubnetMask) en '$targetAlias' (ifIndex $ifIndex)." -ForegroundColor Green
    Write-Host "DNS asignado: $VpnDnsServer | Ruta persistente: 10.77.0.0/16 -> $VpnRouteGateway." -ForegroundColor Green
  }
} else {
  Write-Host "`n=== 3. IP fija en VPN ===" -ForegroundColor Yellow
  Write-Host "Para fijar la IP de servidor $VpnIpAddress en '$VpnAdapterName', vuelve a ejecutar con -SetStaticVpnIp."
}

Write-Host "`n=== Resumen actual de IPs del equipo ===" -ForegroundColor Cyan
Get-NetIPAddress -AddressFamily IPv4 |
  Where-Object { $_.IPAddress -notlike "127.*" -and $_.IPAddress -notlike "169.254.*" } |
  Select-Object InterfaceAlias, IPAddress, PrefixLength, PrefixOrigin |
  Format-Table -AutoSize
