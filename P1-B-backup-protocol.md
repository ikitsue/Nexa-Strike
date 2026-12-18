# Protocole PowerShell — sauvegarde indépendante P1-B

**Document de procédure proposé uniquement. Il n’autorise pas son exécution.** Le protocole n’a pas été exécuté pendant sa rédaction.

## 0. Préconditions et principe d’échec

- Choisir une destination nouvelle sur un **autre disque physique** que le dépôt; une autre lettre ou partition du même disque ne suffit pas. `R:` est un exemple à remplacer.
- Avant toute éventuelle exécution, vérifier que le module Windows `Storage` et les cmdlets `Get-Partition`/`Get-Disk` sont disponibles. Cette disponibilité **n’a pas été vérifiée**.
- Suspendre toute modification de `scripts/audit-readonly/` depuis le début de la capture jusqu’à la création du marqueur final.
- La copie A est une suite de copies de fichiers **séquentielle et non atomique**. Elle ne constitue pas un instantané du système de fichiers.
- Tout écart de chemin, de nombre de fichiers, de taille, de SHA-256, de référence, d’OID ou de contrôle de restauration détecté invalide la sauvegarde : arrêter et ne pas créer `COMPLETE.txt`.
- La vérification finale du worktree ne détecte pas nécessairement une modification suivie d’un retour à l’état initial entre deux observations. La suspension des modifications reste obligatoire.
- Le protocole s’arrête à la première erreur. Conserver les fichiers partiels sans nettoyage automatique; ne pas relancer dans la même destination.
- Seul un dossier contenant `COMPLETE.txt`, créé comme toute dernière opération après réussite de tous les contrôles, peut être déclaré complet.

Vérification locale indicative du support, à adapter si `R:` n’est pas un volume local :

```powershell
Get-Partition -DriveLetter C | Get-Disk |
  Select-Object Number, FriendlyName, BusType, UniqueId
Get-Partition -DriveLetter R | Get-Disk |
  Select-Object Number, FriendlyName, BusType, UniqueId
```

Les numéros de disque doivent différer. Si la disponibilité de `Storage` ou la séparation physique ne peut pas être vérifiée, arrêter.

## 1. Paramètres et fonctions de contrôle

La comparaison utilise `StringComparer.Ordinal`: les chemins sont comparés caractère par caractère, avec casse, sans normalisation Unicode. Pour comparer à Git, seul le séparateur Windows `\` des chemins du worktree est remplacé par `/`; les chemins renvoyés par Git ne sont pas transformés.

```powershell
$ErrorActionPreference = 'Stop'
if ($PSVersionTable.PSVersion -lt [version]'5.1') {
  throw 'Windows PowerShell 5.1 ou plus récent est requis.'
}

$repo = 'C:\Users\ikits\Desktop\document\projet code\NexaStrike'
$sourceRoot = Join-Path $repo 'scripts\audit-readonly'
$backupRoot = 'R:\NexaStrike-P1B-20261126'

$snapshot = '9bb18ae79582843b98936a680494b214ca384e26'
$baseline = '7c031c88d3b0682199c75ea7c4227622d461d0f3'

function Assert-OrdinalSetEqual {
  param(
    [string[]]$Expected,
    [string[]]$Actual,
    [string]$Label
  )

  $expectedSet = [System.Collections.Generic.HashSet[string]]::new(
    [System.StringComparer]::Ordinal
  )
  $actualSet = [System.Collections.Generic.HashSet[string]]::new(
    [System.StringComparer]::Ordinal
  )

  foreach ($value in $Expected) {
    if (-not $expectedSet.Add($value)) {
      throw "$Label : doublon attendu : $value"
    }
  }
  foreach ($value in $Actual) {
    if (-not $actualSet.Add($value)) {
      throw "$Label : doublon observé : $value"
    }
  }

  if ($expectedSet.Count -ne $actualSet.Count) {
    throw "$Label : nombres d’éléments différents."
  }
  foreach ($value in $expectedSet) {
    if (-not $actualSet.Contains($value)) {
      throw "$Label : valeur manquante ou différente : $value"
    }
  }
}

function Get-GitLines {
  param(
    [string]$GitRoot,
    [string]$Label,
    [string[]]$GitArgs
  )

  $lines = @(& git -C $GitRoot @GitArgs)
  $exitCode = $LASTEXITCODE
  if ($exitCode -ne 0) {
    throw "$Label : Git a retourné le code $exitCode."
  }
  if ($lines.Count -eq 0) {
    throw "$Label : sortie Git vide."
  }
  foreach ($line in $lines) {
    if ([string]::IsNullOrEmpty([string]$line)) {
      throw "$Label : sortie Git contenant une ligne vide."
    }
  }
  return $lines
}

function Get-GitOid {
  param(
    [string]$GitRoot,
    [string]$Label,
    [string[]]$GitArgs
  )

  $lines = @(Get-GitLines -GitRoot $GitRoot -Label $Label -GitArgs $GitArgs)
  if ($lines.Count -ne 1 -or ([string]$lines[0] -cnotmatch '^[0-9a-f]{40}$')) {
    throw "$Label : OID absent ou au format inattendu."
  }
  return [string]$lines[0]
}

function Get-AuditRows {
  param([string]$Root)

  $base = $Root.TrimEnd('\')
  $tree = Join-Path $base 'scripts\audit-readonly'
  if (-not (Test-Path -LiteralPath $tree -PathType Container)) {
    throw "Dossier absent : $tree"
  }

  $files = @(Get-ChildItem -LiteralPath $tree -File -Recurse -Force)
  @(
    foreach ($file in $files) {
      [pscustomobject]@{
        path = $file.FullName.Substring($base.Length + 1).Replace('\', '/')
        length = [Int64]$file.Length
        sha256 = (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
      }
    }
  )
}

function Convert-RowsToSignatures {
  param([object[]]$Rows)

  @(
    foreach ($row in $Rows) {
      $lengthText = [Convert]::ToString(
        [Int64]$row.length,
        [Globalization.CultureInfo]::InvariantCulture
      )
      [string]$row.path + '|' + $lengthText + '|' + [string]$row.sha256
    }
  )
}

function Assert-ManifestEqual {
  param(
    [object[]]$Expected,
    [object[]]$Actual,
    [string]$Label
  )

  if ($Expected.Count -ne 21 -or $Actual.Count -ne 21) {
    throw "$Label : il faut exactement 21 fichiers."
  }

  foreach ($row in @($Expected) + @($Actual)) {
    if ([string]$row.path -cnotmatch '^scripts/audit-readonly/.+' -or
        [Int64]$row.length -lt 0 -or
        [string]$row.sha256 -cnotmatch '^[0-9a-f]{64}$') {
      throw "$Label : entrée de manifeste invalide."
    }
  }

  $expectedSignatures = @(Convert-RowsToSignatures -Rows $Expected)
  $actualSignatures = @(Convert-RowsToSignatures -Rows $Actual)
  Assert-OrdinalSetEqual -Expected $expectedSignatures `
    -Actual $actualSignatures -Label $Label
}
```

Les trois énumérations PowerShell récursives de fichiers utilisées ci-dessous — dans `Get-AuditRows`, pour `$sourceFiles` et pour `$archivedFiles` — utilisent `-Force` afin d’inclure les fichiers cachés. Il n’y a pas d’autre énumération récursive de fichiers dans les contrôles de complétude de ce protocole; `git ls-tree -r` examine les chemins enregistrés dans Git, pas les entrées du système de fichiers.

## 2. Contrôle du worktree avant toute écriture

Chaque commande Git qui fournit des chemins, références ou OID passe par une fonction qui vérifie **immédiatement** son code de sortie et sa sortie non vide; le format et le nombre de lignes sont contrôlés avant usage.

```powershell
$sourceRows = @(Get-AuditRows -Root $repo)
if ($sourceRows.Count -ne 21) {
  throw 'Le worktree ne contient pas exactement 21 fichiers.'
}
foreach ($row in $sourceRows) {
  if ([string]$row.path -cnotmatch '^scripts/audit-readonly/.+' -or
      [string]$row.sha256 -cnotmatch '^[0-9a-f]{64}$') {
    throw 'Chemin ou SHA-256 du worktree au format inattendu.'
  }
}

$gitPathsArgs = @(
  '-c', 'core.quotepath=false',
  'ls-tree', '-r', '--name-only', $snapshot, '--', 'scripts/audit-readonly'
)
$gitPaths = @(Get-GitLines -GitRoot $repo -Label 'Chemins du snapshot' -GitArgs $gitPathsArgs)

if ($gitPaths.Count -ne 21) {
  throw 'Le snapshot ne contient pas exactement 21 chemins.'
}
foreach ($path in $gitPaths) {
  if ([string]$path -cnotmatch '^scripts/audit-readonly/.+') {
    throw "Chemin Git inattendu : $path"
  }
}

$worktreePaths = @($sourceRows | ForEach-Object { [string]$_.path })
Assert-OrdinalSetEqual -Expected $gitPaths -Actual $worktreePaths `
  -Label 'Chemins worktree/snapshot'
```

Cette vérification compare les 21 chemins relatifs exacts, sensibles à la casse. Toute absence, différence de casse ou entrée supplémentaire fait arrêter le protocole.

## 3. Vérifier les références avant de créer la sauvegarde

```powershell
$expectedRefs = [ordered]@{
  'refs/agents/aa495799-526f-40a0-a94e-917c11d75713/checkpoints/turn/20' = '9bb18ae79582843b98936a680494b214ca384e26'
  'refs/agents/aa495799-526f-40a0-a94e-917c11d75713/checkpoints/turn/21' = '6ff6bc1e1ae1faf4cb42656dcb16f98bb838932b'
  'refs/agents/aa495799-526f-40a0-a94e-917c11d75713/checkpoints/turn/22' = '7352de21452f492c14e097fe3108c5e74988aa4e'
  'refs/agents/aa495799-526f-40a0-a94e-917c11d75713/checkpoints/turn/23' = '095979c1e8cbb756d49ed643b739fdb2d41ccf1d'
  'refs/agents/aa495799-526f-40a0-a94e-917c11d75713/checkpoints/turn/24' = '9a5c9db4c8f218a4082f5f79a0c432e579531a19'
  'refs/agents/aa495799-526f-40a0-a94e-917c11d75713/checkpoints/turn/25' = 'a0ecac5fce56723d1ab01d2ea3ab9215f0fa915b'
  'refs/agents/aa495799-526f-40a0-a94e-917c11d75713/checkpoints/turn/26' = '788d52a55dc6ae66bcd12d6c225a7c5974c1a401'
  'refs/agents/aa495799-526f-40a0-a94e-917c11d75713/checkpoints/turn/27' = 'c4745068bffb9660d9782143e10e7202bc227666'
}

$refRows = @(
  foreach ($ref in $expectedRefs.Keys) {
    $refArgs = @('rev-parse', '--verify', ($ref + '^{commit}'))
    $actualOid = Get-GitOid -GitRoot $repo -Label "OID de $ref" -GitArgs $refArgs
    if (-not [System.StringComparer]::Ordinal.Equals($actualOid, $expectedRefs[$ref])) {
      throw "OID divergent pour $ref"
    }
    "$ref`t$actualOid"
  }
)

git -C $repo merge-base --is-ancestor $baseline $snapshot
$gitExitCode = $LASTEXITCODE
if ($gitExitCode -ne 0) {
  throw "La baseline n’est pas vérifiée comme ancêtre du snapshot (code $gitExitCode)."
}

$snapshotTree = Get-GitOid -GitRoot $repo -Label 'Arbre du snapshot' `
  -GitArgs @('rev-parse', ($snapshot + ':scripts/audit-readonly'))
$ledgerBlob = Get-GitOid -GitRoot $repo -Label 'Blob ledger.js' `
  -GitArgs @('rev-parse', ($snapshot + ':scripts/audit-readonly/ledger.js'))
```

## 4. Créer A et B, puis sauvegarder A

Ne pas réutiliser une destination existante. `B-git` est créé explicitement et son absence vérifiée **avant** toute écriture de `refs.txt` ou `snapshot-metadata.txt`.

```powershell
if (Test-Path -LiteralPath $backupRoot) {
  throw 'Destination déjà existante; choisir un nouveau chemin sans la remplacer.'
}

New-Item -ItemType Directory -Path $backupRoot | Out-Null
Set-Content -LiteralPath (Join-Path $backupRoot 'STARTED.txt') `
  -Value 'Sauvegarde en cours. Invalide sans COMPLETE.txt.' -Encoding ASCII

$aRoot = Join-Path $backupRoot 'A-worktree'
$bRoot = Join-Path $backupRoot 'B-git'

if (Test-Path -LiteralPath $aRoot) { throw 'A-worktree existe déjà.' }
New-Item -ItemType Directory -Path $aRoot | Out-Null
New-Item -ItemType Directory -Path (Join-Path $aRoot 'scripts') | Out-Null

if (Test-Path -LiteralPath $bRoot) { throw 'B-git existe déjà.' }
New-Item -ItemType Directory -Path $bRoot | Out-Null

$manifestPath = Join-Path $aRoot 'manifest.json'
$manifestJson = ConvertTo-Json -InputObject $sourceRows -Depth 4
Set-Content -LiteralPath $manifestPath -Value $manifestJson -Encoding UTF8

$sourceFiles = @(Get-ChildItem -LiteralPath $sourceRoot -File -Recurse -Force)
if ($sourceFiles.Count -ne 21) { throw 'Inventaire source modifié avant copie.' }

foreach ($file in $sourceFiles) {
  $relativePath = $file.FullName.Substring($repo.Length + 1)
  $destination = Join-Path $aRoot $relativePath
  [System.IO.Directory]::CreateDirectory((Split-Path -Parent $destination)) | Out-Null
  [System.IO.File]::Copy($file.FullName, $destination, $false)
}

$manifestHash = (Get-FileHash -LiteralPath $manifestPath -Algorithm SHA256).Hash.ToLowerInvariant()
if ($manifestHash -cnotmatch '^[0-9a-f]{64}$') { throw 'SHA-256 du manifeste invalide.' }
Set-Content -LiteralPath (Join-Path $aRoot 'manifest.sha256') `
  -Value $manifestHash -Encoding ASCII
```

`File.Copy` ne décode ni ne normalise les fichiers. A garantit les **21 fichiers**, leurs chemins relatifs, leurs tailles et leurs octets, donc leurs fins de ligne. A **ne garantit pas la conservation des répertoires vides**.

## 5. Vérifier A et restaurer A dans un emplacement isolé

La comparaison détecte les fichiers manquants **et supplémentaires**, ainsi que toute différence de chemin, taille ou SHA-256.

```powershell
$expectedRows = ConvertFrom-Json -InputObject (Get-Content -Raw -LiteralPath $manifestPath)
if ($expectedRows -isnot [System.Array] -or $expectedRows.Count -ne 21) {
  throw 'Le manifeste A doit contenir exactement 21 entrées individuelles.'
}
$archiveRows = @(Get-AuditRows -Root $aRoot)
Assert-ManifestEqual -Expected $expectedRows -Actual $archiveRows -Label 'Copie A'

$manifestHashAgain = (Get-FileHash -LiteralPath $manifestPath -Algorithm SHA256).Hash.ToLowerInvariant()
$manifestHashRecorded = (Get-Content -Raw -LiteralPath (Join-Path $aRoot 'manifest.sha256')).Trim()
if (-not [System.StringComparer]::Ordinal.Equals($manifestHashAgain, $manifestHashRecorded)) {
  throw 'Empreinte du manifeste A divergente.'
}

$aRestoreRoot = Join-Path $backupRoot 'A-restore-check'
if (Test-Path -LiteralPath $aRestoreRoot) {
  throw 'A-restore-check existe déjà.'
}
New-Item -ItemType Directory -Path $aRestoreRoot | Out-Null

$archivedTree = Join-Path $aRoot 'scripts\audit-readonly'
$archivedFiles = @(Get-ChildItem -LiteralPath $archivedTree -File -Recurse -Force)
if ($archivedFiles.Count -ne 21) { throw 'Archive A invalide avant restauration.' }

foreach ($file in $archivedFiles) {
  $relativePath = $file.FullName.Substring($aRoot.Length + 1)
  $destination = Join-Path $aRestoreRoot $relativePath
  [System.IO.Directory]::CreateDirectory((Split-Path -Parent $destination)) | Out-Null
  [System.IO.File]::Copy($file.FullName, $destination, $false)
}

$restoredRows = @(Get-AuditRows -Root $aRestoreRoot)
Assert-ManifestEqual -Expected $expectedRows -Actual $restoredRows `
  -Label 'Restauration de contrôle A'
```

Ne pas entourer l’appel à `ConvertFrom-Json` avec `@(...)`: sous Windows PowerShell 5.1, cela peut conserver le tableau JSON comme un seul élément. L’affectation directe ci-dessus conserve les 21 objets comme entrées individuelles; le contrôle de type et de nombre échoue avant comparaison si le manifeste n’a pas cette forme. `Assert-ManifestEqual` compare ensuite les chemins, tailles et SHA-256 de chaque entrée.

La restauration de contrôle est faite depuis A, sous la destination de sauvegarde; elle ne touche pas au dépôt original. Résultat attendu : mêmes 21 chemins exacts, mêmes tailles et mêmes SHA-256 que le manifeste initial.

## 6. Écrire les métadonnées et créer le bundle B

Cette étape intervient après la création de `B-git`. Les OID du snapshot, de la baseline, de l’arbre et du ledger sont contrôlés par `Get-GitOid` avant enregistrement.

```powershell
$refsPath = Join-Path $bRoot 'refs.txt'
Set-Content -LiteralPath $refsPath -Value $refRows -Encoding ASCII

$metadataPath = Join-Path $bRoot 'snapshot-metadata.txt'
@(
  "snapshot=$snapshot"
  "baseline=$baseline"
  "auditTree=$snapshotTree"
  "ledgerBlob=$ledgerBlob"
) | Set-Content -LiteralPath $metadataPath -Encoding ASCII

$bundle = Join-Path $bRoot 'p1b-history.bundle'
if (Test-Path -LiteralPath $bundle) { throw 'Le bundle existe déjà.' }

$bundleArgs = @('bundle', 'create', $bundle) + @($expectedRefs.Keys)
& git -C $repo @bundleArgs
$gitExitCode = $LASTEXITCODE
if ($gitExitCode -ne 0) { throw "Création du bundle échouée (code $gitExitCode)." }
```

Les huit références fournies sont des révisions positives; la commande n’utilise ni exclusions ni plages `A..B`. Le bundle est donc censé contenir l’historique accessible complet de ces références, sans dépendance à des objets du dépôt original. Cette propriété doit être confirmée par `bundle verify` dans le dépôt bare neuf à l’étape 8.

## 7. Contrôler le bundle, ses références et son SHA-256

```powershell
$bundleHash = (Get-FileHash -LiteralPath $bundle -Algorithm SHA256).Hash.ToLowerInvariant()
if ($bundleHash -cnotmatch '^[0-9a-f]{64}$') { throw 'SHA-256 du bundle invalide.' }

$bundleHashPath = Join-Path $bRoot 'p1b-history.bundle.sha256'
Set-Content -LiteralPath $bundleHashPath -Value $bundleHash -Encoding ASCII

$bundleHashAgain = (Get-FileHash -LiteralPath $bundle -Algorithm SHA256).Hash.ToLowerInvariant()
$bundleHashRecorded = (Get-Content -Raw -LiteralPath $bundleHashPath).Trim()
if (-not [System.StringComparer]::Ordinal.Equals($bundleHash, $bundleHashAgain) -or
    -not [System.StringComparer]::Ordinal.Equals($bundleHash, $bundleHashRecorded)) {
  throw 'SHA-256 du bundle divergent.'
}

git -C $repo bundle verify $bundle
$gitExitCode = $LASTEXITCODE
if ($gitExitCode -ne 0) { throw "Vérification initiale du bundle échouée (code $gitExitCode)." }

$bundleHeads = @(Get-GitLines -GitRoot $repo -Label 'Têtes du bundle' `
  -GitArgs @('bundle', 'list-heads', $bundle))
if ($bundleHeads.Count -ne $expectedRefs.Count) {
  throw 'Le bundle ne contient pas exactement les références attendues.'
}

$expectedHeads = @(
  foreach ($ref in $expectedRefs.Keys) {
    "$($expectedRefs[$ref]) $ref"
  }
)
foreach ($line in $bundleHeads) {
  if ([string]$line -cnotmatch '^[0-9a-f]{40} refs/agents/aa495799-526f-40a0-a94e-917c11d75713/checkpoints/turn/(20|21|22|23|24|25|26|27)$') {
    throw "Tête de bundle au format inattendu : $line"
  }
}
Assert-OrdinalSetEqual -Expected $expectedHeads -Actual $bundleHeads `
  -Label 'Références/OID du bundle'
```

Le hash SHA-256 du bundle doit aussi être conservé hors du support de sauvegarde si l’objectif est de détecter une altération simultanée du bundle et de son fichier de somme.

## 8. Restaurer B dans un dépôt bare neuf et indépendant

Le dépôt bare de contrôle doit être nouveau. Il ne doit pas utiliser d’alternates; `bundle verify` est exécuté depuis ce dépôt vide, **avant** le fetch. Un succès prouve que le bundle n’a pas besoin d’objets présents uniquement dans le dépôt original.

```powershell
$restoreGit = Join-Path $bRoot 'restore-check.git'
if (Test-Path -LiteralPath $restoreGit) {
  throw 'Dépôt bare de contrôle déjà existant.'
}

git init --bare $restoreGit
$gitExitCode = $LASTEXITCODE
if ($gitExitCode -ne 0) { throw "Initialisation bare échouée (code $gitExitCode)." }

if (Test-Path -LiteralPath (Join-Path $restoreGit 'objects\info\alternates')) {
  throw 'Alternates détectés; la restauration ne serait pas indépendante.'
}

function Get-BareGitLines {
  param(
    [string]$GitDir,
    [string]$Label,
    [string[]]$GitArgs
  )

  $lines = @(& git "--git-dir=$GitDir" @GitArgs)
  $exitCode = $LASTEXITCODE
  if ($exitCode -ne 0) {
    throw "$Label : Git a retourné le code $exitCode."
  }
  if ($lines.Count -eq 0) {
    throw "$Label : sortie Git vide."
  }
  foreach ($line in $lines) {
    if ([string]::IsNullOrEmpty([string]$line)) {
      throw "$Label : sortie Git contenant une ligne vide."
    }
  }
  return $lines
}

function Get-BareGitOid {
  param(
    [string]$GitDir,
    [string]$Label,
    [string[]]$GitArgs
  )

  $lines = @(Get-BareGitLines -GitDir $GitDir -Label $Label -GitArgs $GitArgs)
  if ($lines.Count -ne 1 -or ([string]$lines[0] -cnotmatch '^[0-9a-f]{40}$')) {
    throw "$Label : OID absent ou au format inattendu."
  }
  return [string]$lines[0]
}

& git "--git-dir=$restoreGit" bundle verify $bundle
$gitExitCode = $LASTEXITCODE
if ($gitExitCode -ne 0) {
  throw "Le bundle n’est pas autonome depuis le dépôt bare vide (code $gitExitCode)."
}

$refPrefix = 'refs/agents/aa495799-526f-40a0-a94e-917c11d75713/checkpoints/turn'
$refspec = '+' + $refPrefix + '/*:' + $refPrefix + '/*'
& git "--git-dir=$restoreGit" fetch $bundle $refspec
$gitExitCode = $LASTEXITCODE
if ($gitExitCode -ne 0) { throw "Fetch depuis le bundle échoué (code $gitExitCode)." }
```

Vérifier ensuite chaque référence restaurée contre l’OID exact de `refs.txt`, puis les deux commits requis :

```powershell
$recordedRefRows = @(Get-Content -LiteralPath $refsPath)
Assert-OrdinalSetEqual -Expected $refRows -Actual $recordedRefRows `
  -Label 'Fichier refs.txt'

$restoredRefRows = @(
  foreach ($line in $recordedRefRows) {
    $parts = $line -split "`t", 2
    if ($parts.Count -ne 2 -or
        $parts[0] -cnotmatch '^refs/agents/aa495799-526f-40a0-a94e-917c11d75713/checkpoints/turn/(20|21|22|23|24|25|26|27)$' -or
        $parts[1] -cnotmatch '^[0-9a-f]{40}$') {
      throw 'Ligne refs.txt au format inattendu.'
    }

    $oid = Get-BareGitOid -GitDir $restoreGit -Label "Référence restaurée $($parts[0])" `
      -GitArgs @('rev-parse', '--verify', ($parts[0] + '^{commit}'))
    if (-not [System.StringComparer]::Ordinal.Equals($oid, $parts[1])) {
      throw "OID restauré divergent pour $($parts[0])"
    }
    "$($parts[0])`t$oid"
  }
)
Assert-OrdinalSetEqual -Expected $recordedRefRows -Actual $restoredRefRows `
  -Label 'Références restaurées'

& git "--git-dir=$restoreGit" cat-file -e ($snapshot + '^{commit}')
$gitExitCode = $LASTEXITCODE
if ($gitExitCode -ne 0) { throw 'Commit 9bb18ae7 absent du dépôt bare restauré.' }

& git "--git-dir=$restoreGit" cat-file -e ($baseline + '^{commit}')
$gitExitCode = $LASTEXITCODE
if ($gitExitCode -ne 0) { throw 'Commit 7c031c88 absent du dépôt bare restauré.' }

& git "--git-dir=$restoreGit" merge-base --is-ancestor $baseline $snapshot
$gitExitCode = $LASTEXITCODE
if ($gitExitCode -ne 0) { throw 'Historique baseline/snapshot invalide après restauration.' }

$restoredTree = Get-BareGitOid -GitDir $restoreGit -Label 'Arbre restauré' `
  -GitArgs @('rev-parse', ($snapshot + ':scripts/audit-readonly'))
if (-not [System.StringComparer]::Ordinal.Equals($restoredTree, $snapshotTree)) {
  throw 'Arbre Git restauré différent du snapshot.'
}

$restoredLedgerBlob = Get-BareGitOid -GitDir $restoreGit -Label 'Blob ledger.js restauré' `
  -GitArgs @('rev-parse', ($snapshot + ':scripts/audit-readonly/ledger.js'))
if (-not [System.StringComparer]::Ordinal.Equals($restoredLedgerBlob, $ledgerBlob)) {
  throw 'Blob ledger.js restauré différent du snapshot.'
}

$restoredGitPaths = @(Get-BareGitLines -GitDir $restoreGit -Label 'Chemins Git restaurés' `
  -GitArgs @('-c', 'core.quotepath=false', 'ls-tree', '-r', '--name-only', $snapshot, '--', 'scripts/audit-readonly'))
if ($restoredGitPaths.Count -ne 21) { throw 'L’arbre Git restauré n’a pas 21 chemins.' }
Assert-OrdinalSetEqual -Expected $gitPaths -Actual $restoredGitPaths `
  -Label 'Chemins Git restaurés'
```

Le dépôt bare de contrôle ne doit être créé qu’à cet emplacement isolé. Ne pas ajouter de remotes, alternates ni objets depuis le dépôt original.

Pour toutes les commandes du bloc B qui ciblent `restore-check.git`, utiliser `--git-dir` explicitement plutôt que `-C`: la politique `safe.bareRepository=explicit` peut refuser la découverte via `-C`. Sous PowerShell, `"--git-dir=$restoreGit"` est transmis comme un seul argument; `$restoreGit` et `$bundle` sont chacun transmis comme un argument distinct, même si leurs chemins contiennent des espaces.

## 9. Dernière vérification A, puis marqueur de complétion

Après réussite de **tous** les contrôles A et B ci-dessus, relire le worktree et le comparer au manifeste initial. Cette vérification intervient immédiatement avant la création de `COMPLETE.txt` :

```powershell
$finalSourceRows = @(Get-AuditRows -Root $repo)
Assert-ManifestEqual -Expected $expectedRows -Actual $finalSourceRows `
  -Label 'Stabilité finale du worktree'
```

Si cette comparaison échoue, arrêter : la sauvegarde est invalide et aucun marqueur ne doit être créé. Cette dernière lecture ne rend pas la copie atomique et ne détecte pas nécessairement une modification suivie d’un retour à l’état initial entre observations.

Seulement après réussite de cette vérification finale, vérifier que le marqueur n’existe pas et exécuter le bloc suivant comme **toute dernière opération** du protocole :

```powershell
$completePath = Join-Path $backupRoot 'COMPLETE.txt'
if (Test-Path -LiteralPath $completePath) {
  throw 'COMPLETE.txt existe déjà; ne pas écraser.'
}
[System.IO.File]::WriteAllText(
  $completePath,
  "A et B vérifiés; snapshot $snapshot; baseline $baseline",
  [System.Text.UTF8Encoding]::new($false)
)
```

Aucune commande ne suit cette écriture. Si l’écriture échoue ou si son contenu est incomplet, la sauvegarde ne doit pas être déclarée valide; aucun fichier partiel n’est supprimé automatiquement.

## Limites restantes

- La disponibilité du module `Storage` et des cmdlets `Get-Partition`/`Get-Disk` reste une précondition à vérifier avant toute éventuelle exécution; elle n’est pas déclarée vérifiée.
- La copie A est séquentielle, non atomique, et ne préserve pas les répertoires vides ni les métadonnées NTFS non demandées; elle préserve les 21 fichiers, leurs chemins, tailles et octets.
- La vérification finale ne détecte pas nécessairement une modification suivie d’un retour à l’état initial entre les observations; suspendre les modifications pendant toute la capture est obligatoire.
- Le bundle préserve les objets et références listés, pas le worktree, l’index, les reflogs ni la configuration Git.
- Le SHA-256 enregistré sur le même support que le bundle ne protège pas contre une altération simultanée du bundle et de son fichier de somme.

Ce document est une correction documentaire, pas une validation finale du protocole ni une autorisation d’exécution. Une nouvelle revue statique est nécessaire avant toute décision distincte. **P1-B reste ouvert.**
