<?php
declare(strict_types=1);

namespace PixflowDesign\WordPress\Http;

use PixflowDesign\WordPress\Admin\WpAdminSurfacePolicy;
use PixflowDesign\WordPress\License\SignedEntitlement;
use PixflowDesign\WordPress\Security\SecretBox;

if (!defined('ABSPATH')) exit;

/** Short-lived browser authority signed by keys already enrolled on the workstation. */
final class BridgeBrowserAccess
{
    public function register_routes(): void
    {
        register_rest_route('pixflow-design/v1', '/bridge/browser-access', [
            'methods' => 'POST', 'permission_callback' => [$this, 'permission'], 'callback' => [$this, 'issue'],
        ]);
    }

    public function permission(\WP_REST_Request $request): bool
    {
        return WpAdminSurfacePolicy::can_use() && wp_get_session_token() !== ''
            && wp_verify_nonce((string) $request->get_header('x_wp_nonce'), 'wp_rest') !== false;
    }

    public function issue(\WP_REST_Request $request): \WP_REST_Response|\WP_Error
    {
        if (!$this->permission($request)) return new \WP_Error('bridge_access_denied', 'Sign in to WordPress again.', ['status' => 403]);
        $site = untrailingslashit(home_url());
        $now = time();
        $claims = ['site' => $site, 'user' => get_current_user_id(), 'blog' => get_current_blog_id(),
            'scope' => current_user_can('manage_options') ? 'admin' : 'editor', 'iat' => $now, 'exp' => $now + 120];
        $payload = SignedEntitlement::encode(wp_json_encode($claims, JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR));
        // A site may have paired in Free mode before activating Pro, or the reverse.
        // Only already-provisioned identities may sign a browser proof.
        $central = get_option('pixflow_design_central_entitlements_v2', []);
        $keys = [$central['installation'] ?? [], get_option('pixflow_design_free_bridge_identity', [])];
        $signatures = [];
        foreach ($keys as $record) {
            if (!is_array($record) || empty($record['private_key']) || empty($record['thumbprint'])) continue;
            $private = SecretBox::decrypt((string) $record['private_key']);
            if ($private === '' || !openssl_sign("pixflow-browser-access-v1\n" . $payload, $signature, $private, OPENSSL_ALGO_SHA256)) continue;
            $signatures[(string) $record['thumbprint']] = SignedEntitlement::encode($signature);
        }
        if (!$signatures) return new \WP_Error('bridge_pairing_required', 'Pair this WordPress installation with Bridge first.', ['status' => 403]);
        $credential = $payload . '.' . SignedEntitlement::encode(wp_json_encode($signatures, JSON_THROW_ON_ERROR));
        return new \WP_REST_Response(['credential' => $credential, 'expiresAt' => $claims['exp']], 200, ['Cache-Control' => 'private, no-store']);
    }
}
