<?php
declare(strict_types=1);

namespace PixflowDesign\WordPress\Http;

if (!defined('ABSPATH')) exit;

/** Enforce the effective provider destination immediately before WordPress sends a request. */
final class ProviderHttpTransport
{
    private const PUBLIC_BASES = [
        'https://api.openai.com', 'https://api.anthropic.com', 'https://generativelanguage.googleapis.com',
        'https://aihubmix.com', 'https://api.sensevoice.cn', 'https://api.senseaudio.cn',
        'https://api.x.ai', 'https://openrouter.ai', 'https://api.imagerouter.io', 'https://api.elevenlabs.io',
        'https://api.fish.audio', 'https://api.minimaxi.chat',
    ];

    public static function request(string $url, array $args, string $base_url, string $protocol, array $trusted_bases = [], int $max_bytes = 4194304, bool $allow_local = true)
    {
        if (!empty($args['stream'])) {
            return new \WP_Error('pixflow_provider_stream', 'Provider responses must be read into memory.');
        }
        $cap = max(1, min(33554432, $max_bytes));
        $limit = (int) ($args['limit_response_size'] ?? 0);
        if ($limit > 0) $cap = min($cap, $limit);
        $args['limit_response_size'] = $cap + 1;
        $args['redirection'] = 0;
        $args['sslverify'] = true;
        $result = self::dispatch($url, $args, $base_url, $protocol, $trusted_bases, $allow_local);
        if (is_array($result) && strlen((string) ($result['body'] ?? '')) > $cap) {
            return new \WP_Error('pixflow_provider_response_size', 'The provider response exceeded the allowed size.');
        }
        return $result;
    }

    private static function dispatch(string $url, array $args, string $base_url, string $protocol, array $trusted_bases, bool $allow_local)
    {
        $origin = self::origin($url);
        if ($origin === null || $origin !== self::origin($base_url)) {
            return new \WP_Error('pixflow_provider_address', 'The provider address is invalid.');
        }
        [$scheme, $host, $port] = $origin;
        if ($scheme === 'https') {
            foreach (array_merge(self::PUBLIC_BASES, $trusted_bases) as $public_base) {
                if (is_string($public_base) && $origin === self::origin($public_base)) {
                    return wp_safe_remote_request($url, $args);
                }
            }
        }

        // WordPress safe HTTP currently requires IPv4 resolution. Pin the validated address
        // for an editor-selected hostname so the socket cannot resolve a different address.
        $ip = $scheme === 'https' ? self::public_address($host) : null;
        $approved = false;
        if ($allow_local) {
            $bases = apply_filters('pixflow_design_provider_base_urls', [], $protocol);
            $approved = (is_array($bases) && in_array($base_url, $bases, true))
                || current_user_can(is_multisite() ? 'manage_network_options' : 'manage_options');
        }
        if ($ip === null) {
            if ($approved) return wp_remote_request($url, $args);
            return new \WP_Error('pixflow_provider_address', 'Use a public HTTPS provider or ask the site operator to approve this provider address.');
        }
        if ($approved) return wp_safe_remote_request($url, $args);

        $proxy = new \WP_HTTP_Proxy();
        if ($proxy->is_enabled() && $proxy->send_through_proxy($url)) {
            return new \WP_Error('pixflow_provider_proxy', 'The site operator must approve this provider for use through the configured proxy.');
        }
        return self::pinned_request($url, $args, $host, $port, $ip);
    }

    private static function origin(string $url): ?array
    {
        if ($url === '' || preg_match('/[\x00-\x20\x7f\\\\]/', $url)) return null;
        $parts = wp_parse_url($url);
        if (!is_array($parts) || empty($parts['host']) || isset($parts['user']) || isset($parts['pass']) || isset($parts['fragment'])) return null;
        $scheme = strtolower((string) ($parts['scheme'] ?? ''));
        if (!in_array($scheme, ['http', 'https'], true)) return null;
        $host = strtolower((string) $parts['host']);
        if (str_ends_with($host, '.')) return null;
        if (!filter_var($host, FILTER_VALIDATE_DOMAIN, FILTER_FLAG_HOSTNAME)
            && !filter_var(trim($host, '[]'), FILTER_VALIDATE_IP, FILTER_FLAG_IPV6)) return null;
        $port = (int) ($parts['port'] ?? ($scheme === 'https' ? 443 : 80));
        return $port > 0 && $port <= 65535 ? [$scheme, $host, $port] : null;
    }

    private static function public_address(string $host): ?string
    {
        $addresses = filter_var($host, FILTER_VALIDATE_IP, FILTER_FLAG_IPV4) ? [$host] : gethostbynamel($host);
        if (!$addresses) return null;
        foreach ($addresses as $ip) {
            if (!filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_IPV4 | FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE)) return null;
            // Cover additional non-global ranges on the supported PHP 8.1 baseline.
            [$a, $b, $c] = array_map('intval', explode('.', $ip));
            if ($a >= 224 || ($a === 100 && $b >= 64 && $b <= 127)
                || ($a === 192 && (($b === 0 && ($c === 0 || $c === 2)) || ($b === 88 && $c === 99)))
                || ($a === 198 && ($b === 18 || $b === 19 || ($b === 51 && $c === 100)))
                || ($a === 203 && $b === 0 && $c === 113)) return null;
        }
        return $addresses[0];
    }

    private static function pinned_request(string $url, array $args, string $host, int $port, string $ip)
    {
        $curl = class_exists(\WpOrg\Requests\Transport\Curl::class) ? \WpOrg\Requests\Transport\Curl::class : 'Requests_Transport_cURL';
        if (!defined('CURLOPT_RESOLVE') || !class_exists($curl) || !$curl::test(['ssl' => true])) {
            return new \WP_Error('pixflow_provider_transport', 'The site needs HTTPS cURL or operator approval to use this custom provider.');
        }

        $reject_transport = static function (): void {
            $exception = class_exists(\WpOrg\Requests\Exception::class) ? \WpOrg\Requests\Exception::class : 'Requests_Exception';
            throw new $exception('Could not pin the approved provider address.', 'pixflow_provider_transport');
        };
        $select_curl = static function ($request_url, $headers, $data, $method, &$options) use ($host, $port, $curl, $reject_transport): void {
            if (self::origin($request_url) !== ['https', $host, $port]) $reject_transport();
            $options['transport'] = $curl;
        };
        $pin = static function ($handle, $request_args, $request_url) use ($url, $host, $port, $ip, $reject_transport): void {
            if ($request_url !== $url) $reject_transport();
            $ok = curl_setopt_array($handle, [
                CURLOPT_RESOLVE => ["$host:$port:$ip"],
                CURLOPT_FRESH_CONNECT => true, CURLOPT_FORBID_REUSE => true, CURLOPT_PROXY => '',
            ]);
            if (!$ok) $reject_transport();
        };
        add_action('requests-requests.before_request', $select_curl, PHP_INT_MAX, 5);
        add_action('requests-fsockopen.before_request', $reject_transport, PHP_INT_MAX, 0);
        add_action('http_api_curl', $pin, PHP_INT_MAX, 3);
        try {
            return wp_safe_remote_request($url, $args);
        } finally {
            remove_action('http_api_curl', $pin, PHP_INT_MAX);
            remove_action('requests-fsockopen.before_request', $reject_transport, PHP_INT_MAX);
            remove_action('requests-requests.before_request', $select_curl, PHP_INT_MAX);
        }
    }
}
