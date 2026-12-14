<?php

declare(strict_types=1);

define('ABSPATH', __DIR__);

final class WP_Error
{
    public function __construct(
        public readonly string $code,
        public readonly string $message,
        public readonly array $data = []
    ) {
    }
}

function is_wp_error(mixed $value): bool
{
    return $value instanceof WP_Error;
}

function wp_check_filetype(string $name): array
{
    return ['type' => match (pathinfo($name, PATHINFO_EXTENSION)) {
        'png' => 'image/png', 'jpg' => 'image/jpeg', 'txt' => 'text/plain',
        'wav' => 'audio/wav', 'mp3' => 'audio/mpeg', default => false,
    }];
}

function wp_tempnam(string $name): string { return $GLOBALS['download_path'] = tempnam(sys_get_temp_dir(), 'pixflow-download-'); }
function wp_safe_remote_get(string $url, array $args): array {
    $GLOBALS['request_options'] = $args;
    $file = fopen($args['filename'], 'wb');
    ftruncate($file, min($GLOBALS['transfer_size'], $args['limit_response_size']));
    fclose($file);
    return ['status' => $GLOBALS['transfer_status']];
}
function wp_remote_retrieve_response_code(array $response): int { return $response['status']; }

// This fixture supplies the parser's identification of the sample independently of its name.
class getID3 {
    public bool $option_tags_process = true;
    public function analyze(string $file): array {
        return ['mime_type' => 'audio/x-wav', 'audio' => ['dataformat' => 'wav']];
    }
}

require_once dirname(__DIR__) . '/src/Media/MediaLibraryService.php';

use PixflowDesign\WordPress\Media\MediaLibraryService;

function assert_media(bool $condition, string $message): void
{
    if ($condition) {
        return;
    }
    fwrite(STDERR, $message . "\n");
    exit(1);
}

$service = new MediaLibraryService();
$sanitize_svg = (new ReflectionClass(MediaLibraryService::class))->getMethod('sanitize_svg');
$svg = '<svg xmlns="http://www.w3.org/2000/svg" width="85" height="85"><circle cx="42" cy="42" r="40"/></svg>';
$standard_doctype = '<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">';
$normalized = $sanitize_svg->invoke($service, '<?xml version="1.0" encoding="utf-8"?>' . "\n" . $standard_doctype . "\n" . $svg);
assert_media(is_string($normalized) && $normalized === $sanitize_svg->invoke($service, $svg), 'A standard SVG 1.1 declaration should be discarded without changing the artwork.');
$unsupported = $sanitize_svg->invoke($service, '<!DOCTYPE svg>' . $svg);
assert_media($unsupported instanceof WP_Error && $unsupported->code === 'pixflow_media_unsafe_svg', 'Unrecognized XML declarations must still be rejected.');

$method = (new ReflectionClass(MediaLibraryService::class))->getMethod('validate_sideload_file');
$method->setAccessible(true);
$temp_dir = sys_get_temp_dir() . DIRECTORY_SEPARATOR . 'pixflow-media-validation-' . bin2hex(random_bytes(4));
mkdir($temp_dir, 0700, true);

try {
    $download = (new ReflectionClass($service))->getMethod('download_media_to_tempfile');
    $transfer_size = 12;
    $transfer_status = 200;
    $saved = $download->invoke($service, 'https://example.com/art.png', 'art.png');
    assert_media(is_string($saved) && filesize($saved) === 12 && $request_options['stream'], 'Normal downloads stream to a private temporary file.');
    unlink($saved);
    $transfer_size = 20 * 1024 * 1024;
    assert_media(is_wp_error($download->invoke($service, 'https://example.com/art.png', 'art.png'))
        && $request_options['limit_response_size'] === 16 * 1024 * 1024 + 1 && !file_exists($download_path),
        'Oversized downloads stop at the stream limit and are removed.');
    $transfer_status = 404;
    $transfer_size = 0;
    assert_media(is_wp_error($download->invoke($service, 'https://example.com/missing', 'art.png')) && !file_exists($download_path), 'HTTP errors clean up the temporary file.');
    $invalid = $temp_dir . DIRECTORY_SEPARATOR . 'chunked.jpg';
    file_put_contents($invalid, "11f3\r\n\x1f\x8bnot-a-jpeg");
    $invalid_result = $method->invoke($service, $invalid, 'team.jpg');
    assert_media($invalid_result instanceof WP_Error, 'Chunked or compressed transport bytes must not become a WordPress image attachment.');
    assert_media($invalid_result->code === 'pixflow_media_invalid_image', 'Invalid raster media must return the image validation error.');

    $valid = $temp_dir . DIRECTORY_SEPARATOR . 'pixel.png';
    file_put_contents($valid, base64_decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', true));
    assert_media($method->invoke($service, $valid, 'pixel.png') === true, 'A valid PNG must remain importable.');
    assert_media(is_wp_error($method->invoke($service, $valid, 'notes.txt')), 'Media bytes cannot be stored under a non-media extension.');
    assert_media(is_wp_error($method->invoke($service, $valid, 'photo.jpg')), 'Raster dimensions alone do not verify the extension.');
    assert_media(is_wp_error($method->invoke($service, $valid, 'pixel.png', 'audio/mpeg')), 'Inline media must agree with its declared type.');
    $wav = $temp_dir . '/sound.wav';
    file_put_contents($wav, 'RIFF' . pack('V', 38) . 'WAVEfmt ' . pack('VvvVVvv', 16, 1, 1, 8000, 16000, 2, 16) . 'data' . pack('Vv', 2, 0));
    assert_media($method->invoke($service, $wav, 'sound.wav', 'audio/wav') === true, 'PCM audio remains usable under native WAV MIME aliases.');
    assert_media(is_wp_error($method->invoke($service, $wav, 'sound.mp3', 'audio/mpeg')), 'An audio file must match the specific format of its filename.');

    $svg = $temp_dir . '/vector.svg';
    file_put_contents($svg, '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"><metadata><notes xmlns="urn:test">author</notes></metadata><circle r="3"/></svg>');
    assert_media($method->invoke($service, $svg, 'drawing.svg') === true, 'Static SVG remains usable.');
    assert_media(!str_contains(file_get_contents($svg), '<metadata') && str_contains(file_get_contents($svg), '<circle'), 'Only the sanitized SVG is stored.');
    file_put_contents($svg, '<svg xmlns="http://www.w3.org/2000/svg"><set attributeName="href" to="#example"/></svg>');
    assert_media(is_wp_error($method->invoke($service, $svg, 'drawing.svg')), 'Dynamic resource attributes are rejected.');
} finally {
    @unlink($svg ?? '');
    @unlink($wav ?? '');
    @unlink($invalid ?? '');
    @unlink($valid ?? '');
    @rmdir($temp_dir);
}

echo "Pixflow Design media sideload validation tests passed.\n";
