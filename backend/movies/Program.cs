using Microsoft.OpenApi.Models;
using Npgsql;
using System.Text.Json;

if (File.Exists(".env"))
{
    foreach (var line in File.ReadLines(".env"))
    {
        var pair = line.Split('=', 2);
        if (pair.Length == 2 && !pair[0].TrimStart().StartsWith('#') && Environment.GetEnvironmentVariable(pair[0].Trim()) == null)
            Environment.SetEnvironmentVariable(pair[0].Trim(), pair[1].Trim());
    }
}
var builder = WebApplication.CreateBuilder(args);
var port = Environment.GetEnvironmentVariable("PORT") ?? "8080";
builder.WebHost.UseUrls($"http://0.0.0.0:{port}");
var uri = new Uri(Environment.GetEnvironmentVariable("DB_URL") ?? throw new InvalidOperationException("DB_URL is required"));
var credentials = uri.UserInfo.Split(':', 2);
var connectionString = new NpgsqlConnectionStringBuilder
{
    Host = uri.Host, Port = uri.Port > 0 ? uri.Port : 5432,
    Database = Uri.UnescapeDataString(uri.AbsolutePath.TrimStart('/')),
    Username = Uri.UnescapeDataString(credentials[0]), Password = Uri.UnescapeDataString(credentials[1]),
    Timeout = 5, CommandTimeout = 10, MaxPoolSize = 5
}.ConnectionString;
builder.Services.AddSingleton(NpgsqlDataSource.Create(connectionString));
builder.Services.AddSingleton<MovieRepository>();
builder.Services.AddEndpointsApiExplorer();
builder.Services.AddSwaggerGen(options =>
{
    options.SwaggerDoc("v1", new OpenApiInfo { Title = "CinemaGo Movies", Version = "v1" });
    options.AddServer(new OpenApiServer { Url = "http://localhost:8082", Description = "Direct (development)" });
    options.AddServer(new OpenApiServer { Url = "http://localhost:8080/api", Description = "Traefik" });
    options.AddSecurityDefinition("Bearer", new OpenApiSecurityScheme { Type = SecuritySchemeType.Http, Scheme = "bearer", BearerFormat = "JWT" });
    options.AddSecurityRequirement(new OpenApiSecurityRequirement { [new OpenApiSecurityScheme { Reference = new OpenApiReference { Type = ReferenceType.SecurityScheme, Id = "Bearer" } }] = Array.Empty<string>() });
});
var app = builder.Build();
await app.Services.GetRequiredService<MovieRepository>().Initialize();
app.UseExceptionHandler(error => error.Run(async context =>
{
    var exception = context.Features.Get<Microsoft.AspNetCore.Diagnostics.IExceptionHandlerFeature>()?.Error;
    context.Response.StatusCode = exception is BadHttpRequestException or JsonException ? 400 : 500;
    await context.Response.WriteAsJsonAsync(new { error = context.Response.StatusCode == 400 ? "invalid request" : "internal server error" });
}));
app.UseStatusCodePages(async status =>
{
    var response = status.HttpContext.Response;
    await response.WriteAsJsonAsync(new { error = response.StatusCode switch { 400 => "invalid request", 404 => "not found", 405 => "method not allowed", 415 => "unsupported content type", _ => "request failed" } });
});
app.Use(async (context, next) =>
{
    if (context.Request.Path == "/openapi.json") context.Request.Path = "/openapi/v1.json";
    await next();
});
app.UseSwagger(options => options.RouteTemplate = "openapi/{documentName}.json");
app.UseSwaggerUI(options => { options.RoutePrefix = "docs"; options.SwaggerEndpoint("../openapi.json", "CinemaGo Movies"); });
app.MapGet("/health", async (MovieRepository repository) => await repository.Healthy() ? Results.Ok(new { status = "ok" }) : Results.Json(new { error = "database unavailable" }, statusCode: 503));
app.MapGet("/movies", async (MovieRepository repository, int page = 1, int pageSize = 20) =>
{
    if (page < 1 || pageSize < 1 || pageSize > 100) return Error(400, "invalid pagination");
    var (items, total) = await repository.List(page, pageSize);
    return Results.Ok(new { items, page, pageSize, total });
}).Produces<MoviePage>();
app.MapGet("/movies/{id}", async (int id, MovieRepository repository) =>
{
    if (id < 1) return Error(400, "invalid id");
    var movie = await repository.Get(id);
    return movie == null ? Error(404, "movie not found") : Results.Ok(movie);
}).Produces<Movie>();
app.MapPost("/movies", async (MovieInput input, HttpContext context, MovieRepository repository) =>
{
    if (AdminError(context) is { } denied) return denied;
    if (Validate(input) is { } invalid) return Error(400, invalid);
    var movie = await repository.Create(input);
    return Results.Created($"/movies/{movie.Id}", movie);
}).Produces<Movie>(201);
app.MapPut("/movies/{id}", async (int id, MovieInput input, HttpContext context, MovieRepository repository) =>
{
    if (AdminError(context) is { } denied) return denied;
    if (id < 1) return Error(400, "invalid id");
    if (Validate(input) is { } invalid) return Error(400, invalid);
    var movie = await repository.Update(id, input);
    return movie == null ? Error(404, "movie not found") : Results.Ok(movie);
}).Produces<Movie>();
app.MapDelete("/movies/{id}", async (int id, HttpContext context, MovieRepository repository) =>
{
    if (AdminError(context) is { } denied) return denied;
    if (id < 1) return Error(400, "invalid id");
    return await repository.Delete(id) ? Results.NoContent() : Error(404, "movie not found");
});
app.Run();

static IResult Error(int status, string message) => Results.Json(new { error = message }, statusCode: status);
static IResult? AdminError(HttpContext context)
{
    if (!Guid.TryParse(context.Request.Headers["X-User-Id"].ToString(), out _)) return Error(401, "authentication required");
    return context.Request.Headers["X-User-Role"].ToString() == "admin" ? null : Error(403, "admin required");
}
static string? Validate(MovieInput input)
{
    if (string.IsNullOrWhiteSpace(input.Title) || input.Title.Trim().Length > 200) return "invalid title";
    if (string.IsNullOrWhiteSpace(input.Genre) || input.Genre.Trim().Length > 100) return "invalid genre";
    if (input.Duration is < 1 or > 1000) return "invalid duration";
    if (string.IsNullOrWhiteSpace(input.Description) || input.Description.Trim().Length > 5000) return "invalid description";
    if (!string.IsNullOrWhiteSpace(input.PosterUrl) && (input.PosterUrl.Length > 2000 || !Uri.TryCreate(input.PosterUrl, UriKind.Absolute, out var url) || (url.Scheme != "http" && url.Scheme != "https"))) return "invalid poster url";
    return null;
}

public record Movie(int Id, string Title, string Genre, int Duration, string Description, string? PosterUrl);
public record MovieInput(string? Title, string? Genre, int Duration, string? Description, string? PosterUrl);
public record MoviePage(List<Movie> Items, int Page, int PageSize, long Total);
