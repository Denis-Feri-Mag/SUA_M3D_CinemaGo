param([string]$Base = 'http://localhost:8080/api')
$ErrorActionPreference = 'Stop'
$health = Invoke-RestMethod "$Base/movies/health"
if ($health.status -ne 'ok') { throw 'Movies health check failed' }
$null = Invoke-RestMethod "$Base/movies?page=1&pageSize=20"
$email = Read-Host 'Admin email'
$password = Read-Host 'Admin password' -AsSecureString
$credential = [pscredential]::new($email,$password)
$login = Invoke-RestMethod "$Base/users/login" -Method Post -ContentType 'application/json' -Body (@{ email=$email; password=$credential.GetNetworkCredential().Password } | ConvertTo-Json)
if ($login.user.role -ne 'admin') { throw 'Admin required' }
$headers = @{ Authorization = "Bearer $($login.token)" }
$body = @{title='CinemaGo smoke test'; genre='Test'; duration=90; description='Temporary test movie'; posterUrl=$null}
$movie = Invoke-RestMethod "$Base/movies" -Method Post -Headers $headers -ContentType 'application/json' -Body ($body | ConvertTo-Json)
try {
    $read = Invoke-RestMethod "$Base/movies/$($movie.id)"
    if ($read.title -ne $body.title) { throw 'Read failed' }
    $body.title = 'CinemaGo smoke test updated'
    $updated = Invoke-RestMethod "$Base/movies/$($movie.id)" -Method Put -Headers $headers -ContentType 'application/json' -Body ($body | ConvertTo-Json)
    if ($updated.title -ne $body.title) { throw 'Update failed' }
} finally {
    Invoke-RestMethod "$Base/movies/$($movie.id)" -Method Delete -Headers $headers | Out-Null
}
Write-Host 'Movies health and CRUD smoke test passed.'
