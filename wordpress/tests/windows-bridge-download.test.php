<?php
declare(strict_types=1);

define('ABSPATH', __DIR__);
require_once __DIR__ . '/../src/Bridge/BridgeConfig.php';
require_once __DIR__ . '/../src/Bridge/AdminBridgeStatus.php';

function wp_remote_get(string $url, array $options): array { return $GLOBALS['manifest_response']; }
function is_wp_error($response): bool { return false; }
function wp_remote_retrieve_response_code(array $response): int { return $response['status']; }
function wp_remote_retrieve_body(array $response): string { return $response['body']; }
function nocache_headers(): void {}
final class DownloadRedirect extends Exception {}
function wp_redirect(string $url): void { throw new DownloadRedirect($url); }

$controller = new PixflowDesign\WordPress\Bridge\AdminBridgeStatus(new PixflowDesign\WordPress\Bridge\BridgeConfig());
$installer = 'https://pixflow.dev/downloads/pixflow-design-bridge/packages/pixflow-design-bridge-2.3.3-win-x64-setup.exe';
$fallback = 'https://pixflow.dev/download-bridge';
foreach ([
    [200, $installer, $installer],
    [200, str_replace('2.3.3', '2.1.2', $installer), $fallback],
    [200, str_replace('pixflow.dev', 'example.test', $installer), $fallback],
    [503, $installer, $fallback],
] as [$status, $advertised, $expected]) {
    $GLOBALS['manifest_response'] = ['status' => $status, 'body' => json_encode([
        'version' => '2.3.3', 'product' => 'pixflow-design-bridge', 'installers' => ['windows' => $advertised],
    ])];
    try {
        $controller->download_windows_bridge();
        throw new RuntimeException('Expected a redirect');
    } catch (DownloadRedirect $redirect) {
        if ($redirect->getMessage() !== $expected) throw new RuntimeException('Incorrect Windows installer');
    }
}
echo "Windows Bridge download cases passed.\n";
