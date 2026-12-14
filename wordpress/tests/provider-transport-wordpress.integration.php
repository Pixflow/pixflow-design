<?php
declare(strict_types=1);
namespace PixflowDesign\WordPress\Http {
    // Observe and apply the production cURL settings to a native handle without opening a socket.
    function curl_setopt_array($handle, array $settings): bool {
        $GLOBALS['curl_settings'] = $settings;
        return \curl_setopt_array($handle, $settings);
    }
}
namespace {
    $root = getenv('PIXFLOW_QA_WP_ROOT');
    if (!$root) { echo "Set PIXFLOW_QA_WP_ROOT to run the offline WordPress HTTP-hook integration.\n"; exit(0); }
    define('ABSPATH', rtrim($root, '/\\') . '/');
    require ABSPATH . 'wp-includes/plugin.php';
    require ABSPATH . 'wp-includes/Requests/src/Autoload.php';
    \WpOrg\Requests\Autoload::register();
    require ABSPATH . 'wp-includes/class-wp-http-requests-hooks.php';
    require dirname(__DIR__) . '/src/autoload.php';

    class WP_HTTP_Proxy { public function is_enabled(): bool { return false; } }
    class WP_Error { public function __construct(public string $code, public string $message) {} public function get_error_message(): string { return $this->message; } }
    class WP_REST_Request { public function get_json_params(): array { return ['protocol'=>'openai', 'baseUrl'=>'https://8.8.8.8/v1']; } }
    class WP_REST_Response { public function __construct(public array $data, public int $status = 200) {} }
    function sanitize_key($value) { return $value; }
    function sanitize_text_field($value) { return $value; }
    function wp_parse_url($url, $component = -1) { return parse_url($url, $component); }
    function is_multisite(): bool { return false; }
    function current_user_can($cap): bool { return $cap === 'edit_posts'; }
    function is_wp_error($value): bool { return $value instanceof WP_Error; }
    function wp_remote_retrieve_response_code($value): int { return 200; }
    function wp_remote_retrieve_body($value): string { return $value['body']; }
    function ensure(bool $condition, string $message): void { if (!$condition) throw new RuntimeException($message); }
    function wp_safe_remote_request(string $url, array $args) {
        $hooks = new WP_HTTP_Requests_Hooks($url, $args);
        $headers = $args['headers']; $body = null; $method = $args['method']; $options = [];
        $hooks->dispatch('requests.before_request', [&$url, &$headers, &$body, &$method, &$options]);
        ensure(($options['transport'] ?? null) === \WpOrg\Requests\Transport\Curl::class, 'Native WordPress must select cURL before transport dispatch.');
        $handle = curl_init();
        $hooks->dispatch('curl.before_send', [&$handle]);
        $settings = $GLOBALS['curl_settings'];
        ensure($settings[CURLOPT_RESOLVE] === ['8.8.8.8:443:8.8.8.8'] && $settings[CURLOPT_PROXY] === '', 'The actual cURL handle must receive the approved address and proxy policy.');
        $denied = false;
        try { $hooks->dispatch('fsockopen.before_request'); } catch (\WpOrg\Requests\Exception $error) { $denied = true; }
        ensure($denied, 'Fallback sockets must stop before connecting.');
        return ['body'=>'{"data":[{"id":"fixture-model"}]}'];
    }

    $route = new \PixflowDesign\WordPress\Http\Routes\ProviderSettingsRoutes();
    $result = $route->models(new WP_REST_Request());
    ensure(($result->data['models'][0]['id'] ?? null) === 'fixture-model', 'The provider route must preserve the synthetic model result.');
    foreach (['requests-requests.before_request', 'http_api_curl', 'requests-fsockopen.before_request'] as $hook) {
        ensure(has_action($hook) === false, 'A provider request cannot leave its policy on a subsequent request.');
    }
    echo "Native WordPress Requests hooks selected and pinned cURL, rejected socket fallback and cleared callbacks. No network send.\n";
}
