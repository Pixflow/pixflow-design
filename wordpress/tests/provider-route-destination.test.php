<?php
declare(strict_types=1);
define('ABSPATH', __DIR__);
require __DIR__ . '/fixtures/provider-transport-double.php';
require dirname(__DIR__) . '/src/autoload.php';
final class WP_REST_Request {
    public function __construct(public array $body) {}
    public function get_json_params(): array { return $this->body; }
    public function get_param(string $key): mixed { return $this->body[$key] ?? null; }
}
final class WP_REST_Response {
    public function __construct(public mixed $data, public int $status = 200) {}
    public function header(string $key, string $value): void {}
}
final class WP_Error { public function get_error_message(): string { return 'Fixture transport denied.'; } }
function is_wp_error($value): bool { return $value instanceof WP_Error; }
function sanitize_key($value) { return $value; }
function sanitize_text_field($value) { return $value; }
function wp_json_encode($value): string { return json_encode($value, JSON_THROW_ON_ERROR); }
function wp_parse_url($url, $component = -1) { return parse_url($url, $component); }
function current_user_can($cap): bool { return $cap === 'edit_posts'; }
function check(bool $value, string $description): void { if (!$value) throw new RuntimeException($description); }

$routes = new PixflowDesign\WordPress\Http\Routes\ProviderSettingsRoutes();
check($routes->can_use_provider_settings(), 'Authorized editors should retain provider features.');
$provider_fixture = static fn() => new WP_Error();
foreach (['models', 'test_provider', 'proxy_stream'] as $method) {
    $provider_dispatches = [];
    $base = 'https://provider.example:8443/v1';
    $request = new WP_REST_Request(['baseUrl'=>$base, 'protocol'=>'openai', 'apiKey'=>'fixture', 'model'=>'fixture', 'messages'=>[]]);
    $routes->$method($request);
    check(count($provider_dispatches) === 1, "$method uses the checked transport exactly once.");
    $call = $provider_dispatches[0];
    check($call['base'] === $base && str_starts_with($call['url'], $base . '/') && $call['protocol'] === 'openai', "$method binds dispatch to the configured endpoint.");
    check($call['max_bytes'] === 4194304 && !$call['trusted'], "$method permits only the central transport defaults.");
}
$routes->models(new WP_REST_Request(['baseUrl'=>'https://provider.example:8443/v1','protocol'=>'aihubmix']));
check(str_starts_with(end($provider_dispatches)['url'], 'https://provider.example:8443/'), 'Catalog discovery preserves the approved custom port.');
echo "Provider discovery, connection-test and streaming transport contracts passed.\n";
