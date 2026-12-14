<?php
declare(strict_types=1);
namespace PixflowDesign\WordPress\Security {
    final class SecretBox { public static function decrypt(string $id): string { return $id === 'fixture-key' ? $GLOBALS['pem'] : ''; } }
}
namespace PixflowDesign\WordPress\Admin {
    final class WpAdminSurfacePolicy { public static function can_use(): bool { return $GLOBALS['eligible']; } }
}
namespace {
    define('ABSPATH', __DIR__);
    final class WP_REST_Request { public function __construct(private string $nonce) {} public function get_header(string $key): string { return $key === 'x_wp_nonce' ? $this->nonce : ''; } }
    final class WP_Error { public function __construct(public string $code, string $message, array $data) {} }
    final class WP_REST_Response { public function __construct(public array $data, public int $status, public array $headers) {} }
    function wp_verify_nonce(string $nonce, string $action): bool { return $nonce === 'fixture-nonce' && $action === 'wp_rest'; }
    function wp_get_session_token(): string { return $GLOBALS['cookie']; }
    function home_url(): string { return 'https://fixture.test/site/'; }
    function untrailingslashit(string $url): string { return rtrim($url, '/'); }
    function get_current_user_id(): int { return 9; }
    function get_current_blog_id(): int { return 3; }
    function current_user_can(string $capability): bool { return $capability === 'manage_options' && $GLOBALS['admin']; }
    function wp_json_encode(mixed $value, int $flags = 0): string { return json_encode($value, $flags); }
    function get_option(string $name, mixed $default): mixed { return $GLOBALS['keys'][$name] ?? $default; }
    function check(bool $value): void { if (!$value) throw new RuntimeException('Browser authorization assertion failed.'); }
    require __DIR__ . '/../src/License/SignedEntitlement.php';
    require __DIR__ . '/../src/Http/BridgeBrowserAccess.php';
    $route = new \PixflowDesign\WordPress\Http\BridgeBrowserAccess();
    $eligible = true; $cookie = 'fixture-session'; $admin = false; $keys = [];
    $authorized = new WP_REST_Request('fixture-nonce');
    check($route->issue($authorized) instanceof WP_Error);
    $openssl = ['private_key_bits' => 2048, 'config' => __DIR__ . '/../src/License/installation-openssl.cnf'];
    $rsa = openssl_pkey_new($openssl);
    check($rsa !== false && openssl_pkey_export($rsa, $pem, null, $openssl));
    $keys['pixflow_design_free_bridge_identity'] = ['private_key' => 'fixture-key', 'thumbprint' => 'fixture'];
    foreach (['editor', 'admin'] as $role) {
        $admin = $role === 'admin';
        $response = $route->issue($authorized);
        check($response instanceof WP_REST_Response && $response->headers['Cache-Control'] === 'private, no-store');
        [$encoded, $signatures] = explode('.', $response->data['credential']);
        $claims = json_decode(base64_decode(strtr($encoded, '-_', '+/')), true);
        $signature = json_decode(base64_decode(strtr($signatures, '-_', '+/')), true)['fixture'];
        check(openssl_verify("pixflow-browser-access-v1\n" . $encoded, base64_decode(strtr($signature, '-_', '+/')), openssl_pkey_get_details($rsa)['key'], OPENSSL_ALGO_SHA256) === 1);
        check($claims['scope'] === $role && $claims['site'] === 'https://fixture.test/site' && $claims['user'] === 9 && $claims['blog'] === 3 && $claims['exp'] - $claims['iat'] === 120);
    }
    check($route->issue(new WP_REST_Request('')) instanceof WP_Error);
    $cookie = ''; check($route->issue($authorized) instanceof WP_Error);
    $cookie = 'fixture-session'; $eligible = false; check($route->issue($authorized) instanceof WP_Error);
    echo "Bridge browser access passed\n";
}
