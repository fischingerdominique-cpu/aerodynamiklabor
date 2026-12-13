$ErrorActionPreference = 'Stop'
$cities = @(
  @{ id = 'hamburg'; name = 'Hamburg OpenStreetMap'; bbox = '9.992,53.547,10.006,53.562' },
  @{ id = 'munich'; name = 'Munich OpenStreetMap'; bbox = '11.572,48.130,11.585,48.143' },
  @{ id = 'amsterdam'; name = 'Amsterdam OpenStreetMap'; bbox = '4.8895,52.3685,4.8995,52.3785' }
)
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$tmp = Join-Path $root '.tmp-osm-city-build'
New-Item -ItemType Directory -Force -Path $tmp | Out-Null
$supportedRoads = @('motorway','motorway_link','trunk','trunk_link','primary','primary_link','secondary','secondary_link','tertiary','tertiary_link','unclassified','residential','living_street','service')
$all = [ordered]@{}

foreach ($city in $cities) {
  $url = 'https://api.openstreetmap.org/api/0.6/map?bbox=' + $city.bbox
  $response = Invoke-WebRequest -Uri $url -Headers @{
    'User-Agent' = 'R1Aerodynamiklabor/1.0 (OpenStreetMap city maps)'
    'Accept' = 'application/xml'
  } -UseBasicParsing
  [xml]$xml = $response.Content
  $bounds = $city.bbox.Split(',') | ForEach-Object { [double]$_ }
  $lat0 = ($bounds[1] + $bounds[3]) / 2
  $lon0 = ($bounds[0] + $bounds[2]) / 2
  $latScale = 110574.0 / 3.0
  $lonScale = 111320.0 * [Math]::Cos($lat0 * [Math]::PI / 180) / 3.0
  $nodes = [System.Collections.Generic.Dictionary[string, object]]::new()
  foreach ($node in $xml.osm.node) {
    $nodes[[string]$node.id] = @((([double]$node.lon - $lon0) * $lonScale), (($lat0 - [double]$node.lat) * $latScale))
  }
  $roads = [System.Collections.Generic.List[object]]::new()
  $buildings = [System.Collections.Generic.List[object]]::new()
  foreach ($way in $xml.osm.way) {
    $tags = @{}
    foreach ($tag in $way.tag) { $tags[[string]$tag.k] = [string]$tag.v }
    $points = [System.Collections.Generic.List[object]]::new()
    foreach ($nd in $way.nd) { if ($nodes.ContainsKey([string]$nd.ref)) { $points.Add($nodes[[string]$nd.ref]) } }
    if ($tags.highway -and $supportedRoads -contains $tags.highway -and $points.Count -gt 1) {
      $reduced = [System.Collections.Generic.List[object]]::new()
      $reduced.Add($points[0]); $last = $points[0]
      for ($i = 1; $i -lt $points.Count - 1; $i++) {
        $dx = $points[$i][0] - $last[0]; $dz = $points[$i][1] - $last[1]
        if ([Math]::Sqrt($dx*$dx + $dz*$dz) -ge 2.5) { $reduced.Add($points[$i]); $last = $points[$i] }
      }
      $reduced.Add($points[$points.Count - 1])
      $coords = [System.Collections.Generic.List[double]]::new()
      foreach ($p in $reduced) { $coords.Add([Math]::Round($p[0], 1)); $coords.Add([Math]::Round($p[1], 1)) }
      $roads.Add(@($tags.highway, @($coords.ToArray())))
    }
    if ($tags.building -and $points.Count -gt 3) {
      $xs = @($points | ForEach-Object { $_[0] }); $zs = @($points | ForEach-Object { $_[1] })
      $x0 = ($xs | Measure-Object -Minimum).Minimum; $x1 = ($xs | Measure-Object -Maximum).Maximum
      $z0 = ($zs | Measure-Object -Minimum).Minimum; $z1 = ($zs | Measure-Object -Maximum).Maximum
      $bw = $x1 - $x0; $bd = $z1 - $z0
      if ($bw -ge 1.15 -and $bd -ge 1.15) {
        $levels = 0; if ($tags['building:levels'] -match '^\d+') { $levels = [Math]::Min(24, [int]$Matches[0]) }
        $height = 0; if ($tags.height -match '^\s*[\d.]+') { $height = [Math]::Min(95, [double]$Matches[0]) }
        $buildings.Add(@([Math]::Round(($x0+$x1)/2,1),[Math]::Round(($z0+$z1)/2,1),[Math]::Round($bw,1),[Math]::Round($bd,1),$tags.building,$levels,$height))
      }
    }
  }
  if (!$roads.Count -or !$buildings.Count) { throw "$($city.name): unvollständiger OSM-Ausschnitt: $($roads.Count) Straßen, $($buildings.Count) Gebäude" }
  $all[$city.id] = [ordered]@{
    name = $city.name; attribution = 'OpenStreetMap contributors'; license = 'ODbL 1.0'
    bbox = @($bounds[0],$bounds[1],$bounds[2],$bounds[3]); roads = @($roads.ToArray()); buildings = @($buildings.ToArray())
  }
  Write-Output "$($city.name): $($roads.Count) Straßen, $($buildings.Count) Gebäude"
}

$json = ConvertTo-Json -InputObject $all -Depth 20 -Compress
$content = "/* Compact OpenStreetMap city extracts, ODbL 1.0. */`nwindow.R1OSMCities=Object.assign({berlin:window.R1OSM},window.R1OSMCities||{},$json);`n"
[System.IO.File]::WriteAllText((Join-Path $root 'osm-city-extra.js'), $content, [System.Text.UTF8Encoding]::new($false))
Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue
