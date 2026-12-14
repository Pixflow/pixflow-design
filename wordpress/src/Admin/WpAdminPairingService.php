<?php

declare(strict_types=1);

namespace PixflowDesign\WordPress\Admin;

use PixflowDesign\WordPress\Pages\AtomicDestinationStore;

if (!defined('ABSPATH')) {
    exit;
}

/**
 * Explicit site/user pairing for headless `od` access.
 *
 * Browser REST nonces and the public site hash are deliberately not accepted
 * as CLI credentials. The bearer token is shown once, stored only as a hash,
 * can be revoked from the authenticated browser, and is bound to this site
 * and the issuing user.
 */
final class WpAdminPairingService
{
    private const USER_META_KEY = 'pixflow_design_wp_admin_pairings_v1';
    private const DEFAULT_TTL = 2_592_000; // 30 days
    private const MAX_PAIRINGS = 8;

    /** @return array{token:string, tokenId:string, siteId:string, userId:string, expiresAt:int} */
    public function issue(?int $user_id = null, int $ttl = self::DEFAULT_TTL): array
    {
        $user_id = $user_id ?: get_current_user_id();
        if ($user_id <= 0) throw new \RuntimeException('A signed-in user is required for pairing.');
        if (!WpAdminSurfacePolicy::can_use()) throw new \RuntimeException('The current user cannot pair Pixflow WP Admin access.');

        $ttl = max(300, min($ttl, self::DEFAULT_TTL));
        $token_id = 'pair_' . wp_generate_uuid4();
        // The authentication grammar deliberately accepts only a URL/header-safe
        // alphabet. Generate the secret from raw bytes so every issued token can
        // be authenticated without relying on WordPress's punctuation options.
        $secret = bin2hex(random_bytes(32));
        $token = 'pfwp_' . $user_id . '_' . $secret;
        $now = time();
        $record = [
            'tokenId' => $token_id,
            'siteIssued' => true,
            'tokenHash' => hash('sha256', $token),
            'siteId' => $this->site_id(),
            'userId' => (string) $user_id,
            'issuedAt' => $now,
            'expiresAt' => $now + $ttl,
            'lastUsedAt' => null,
            'revokedAt' => null,
        ];
        $saved = $this->change_records($user_id, static function (array $records) use ($token_id, $record): array {
            $records = [$token_id => $record] + $records;
            uasort($records, static fn(array $left, array $right): int => ((int) $right['issuedAt']) <=> ((int) $left['issuedAt']));
            return array_slice($records, 0, self::MAX_PAIRINGS, true);
        });
        if (!$saved) throw new \RuntimeException('The WordPress pairing could not be saved. Please retry.');

        return [
            'token' => $token,
            'tokenId' => $token_id,
            'siteId' => $this->site_id(),
            'userId' => (string) $user_id,
            'expiresAt' => $now + $ttl,
        ];
    }

    /** @return array{userId:int, tokenId:string}|null */
    public function authenticate_token(string $token, ?string $required_capability = null, bool $record_use = true): ?array
    {
        $token = trim($token);
        if (!preg_match('/^pfwp_(\d+)_([A-Za-z0-9_\-]+)$/', $token, $match)) return null;
        $user_id = (int) $match[1];
        if ($user_id <= 0) return null;
        $hash = hash('sha256', $token);
        $records = $this->records($user_id);
        foreach ($records as $token_id => $record) {
            if (!is_array($record) || !hash_equals((string) ($record['tokenHash'] ?? ''), $hash)) continue;
            if (($record['siteId'] ?? '') !== $this->site_id()) return null;
            if (!empty($record['revokedAt']) || (int) ($record['expiresAt'] ?? 0) <= time()) return null;
            $previous_user = get_current_user_id();
            wp_set_current_user($user_id);
            if (!WpAdminSurfacePolicy::can_use() || ($required_capability !== null && !current_user_can($required_capability))) {
                wp_set_current_user($previous_user);
                return null;
            }
            // Status probes must not rewrite the pairing record or impersonate its owner.
            if (!$record_use) {
                wp_set_current_user($previous_user);
                return ['userId' => $user_id, 'tokenId' => (string) $token_id];
            }
            $active = $this->change_records($user_id, static function (array $latest) use ($token_id, $hash): ?array {
                $record = $latest[$token_id] ?? null;
                if (!is_array($record) || !hash_equals((string) ($record['tokenHash'] ?? ''), $hash)
                    || !empty($record['revokedAt']) || (int) ($record['expiresAt'] ?? 0) <= time()) return null;
                $latest[$token_id]['lastUsedAt'] = time();
                return $latest;
            });
            if (!$active) {
                wp_set_current_user($previous_user);
                return null;
            }
            return ['userId' => $user_id, 'tokenId' => (string) $token_id];
        }
        return null;
    }

    public function authenticate_request(\WP_REST_Request $request): bool
    {
        if (WpAdminSurfacePolicy::can_use()) return true;
        $header = trim((string) $request->get_header('authorization'));
        // Some CGI/FastCGI stacks expose Authorization only through the server
        // variable and do not hydrate it into WP_REST_Request headers.
        if ($header === '') {
            $header = (string) ($_SERVER['HTTP_AUTHORIZATION'] ?? $_SERVER['REDIRECT_HTTP_AUTHORIZATION'] ?? '');
        }
        if (!preg_match('/^Bearer\s+(.+)$/i', trim($header), $match)) return false;
        return $this->authenticate_token((string) $match[1]) !== null;
    }

    public function revoke(string $token_id, ?int $user_id = null): bool
    {
        $user_id = $user_id ?: get_current_user_id();
        if ($user_id <= 0 || !WpAdminSurfacePolicy::can_use()) return false;
        $site_id = $this->site_id();
        return $this->change_records($user_id, static function (array $records) use ($token_id, $site_id): ?array {
            if (($records[$token_id]['siteId'] ?? '') !== $site_id) return null;
            $records[$token_id]['revokedAt'] ??= time();
            return $records;
        }, $token_id);
    }

    /** @return list<array<string, mixed>> */
    public function list(?int $user_id = null): array
    {
        $user_id = $user_id ?: get_current_user_id();
        $records = $this->records($user_id);
        return array_values(array_map(static function (array $record): array {
            unset($record['tokenHash'], $record['siteIssued']);
            return $record;
        }, $records));
    }

    public function site_id(): string
    {
        return hash('sha256', untrailingslashit(home_url('/')));
    }

    /** @return array<string, array<string, mixed>> */
    private function records(int $user_id): array
    {
        $records = get_option(self::USER_META_KEY . '_' . $user_id, null);
        return $records === null ? $this->legacy_records($user_id) : (is_array($records) ? $records : []);
    }

    /** The pre-upgrade user meta is network-wide. Only its issuing blog may adopt each credential. */
    private function legacy_records(int $user_id): array
    {
        $legacy = get_user_meta($user_id, self::USER_META_KEY, true);
        $site = $this->site_id();
        return array_filter(is_array($legacy) ? $legacy : [], static fn($row): bool => is_array($row)
            && ($row['siteId'] ?? '') === $site && (int) ($row['userId'] ?? 0) === $user_id);
    }

    private function change_records(int $user_id, callable $change, ?string $revoked_id = null): bool
    {
        $key = self::USER_META_KEY . '_' . $user_id;
        try {
            for ($attempt = 0; $attempt < 5; $attempt++) {
                $previous = get_option($key, null);
                if ($previous !== null && !is_array($previous)) return false;
                $records = $previous ?? $this->legacy_records($user_id);
                $next = $change($records);
                if ($next === null) return false;
                $evicted = array_diff_key($records, $next);
                if ($evicted && !LegacyGrantStore::retire($user_id, self::USER_META_KEY, 'revokedAt', $evicted)) return false;
                $saved = $previous === null ? AtomicDestinationStore::reserve($key, $next)
                    : ($next === $previous || AtomicDestinationStore::replace($key, $previous, $next));
                if (!$saved) continue;
                return $revoked_id === null || LegacyGrantStore::retire($user_id, self::USER_META_KEY, 'revokedAt', [$revoked_id => $next[$revoked_id]]);
            }
        } catch (\RuntimeException) {
            // Credential creation and validation require a confirmed storage result.
        }
        return false;
    }
}
