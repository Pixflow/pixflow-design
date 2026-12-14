<?php
declare(strict_types=1);
namespace PixflowDesign\WordPress\Http;

/** Caller tests capture dispatch and synthetic replies without resolving or connecting to a host. */
final class ProviderHttpTransport
{
    public static function request(string $url, array $args, string $base, string $protocol, array $trusted = [],
        int $max_bytes = 4194304, bool $allow_local = true): mixed
    {
        $GLOBALS['provider_dispatches'][] = compact('url', 'args', 'base', 'protocol', 'trusted', 'max_bytes', 'allow_local');
        return ($GLOBALS['provider_fixture'])($url, $args);
    }
}
