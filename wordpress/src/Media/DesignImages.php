<?php
declare(strict_types=1);
namespace PixflowDesign\WordPress\Media;
if (!defined('ABSPATH')) exit;

/** Local, provider-independent design assets. Never creates attachments or fetches remote URLs. */
final class DesignImages
{
    public static function placeholders(): array
    {
        $sizes = ['1:1'=>[800,800], '4:3'=>[1200,900], '3:2'=>[1200,800], '16:9'=>[1280,720], '3:4'=>[900,1200], '9:16'=>[720,1280]];
        $items = [];
        foreach ($sizes as $ratio => [$width, $height]) {
            $filename = 'placeholder-' . str_replace(':', '-', $ratio) . '.webp';
            $items[] = ['url'=>plugins_url('assets/design-placeholders/'.$filename, dirname(__DIR__, 2).'/pixflow-ai.php'), 'aspectRatio'=>$ratio, 'width'=>$width, 'height'=>$height, 'mimeType'=>'image/webp', 'placeholder'=>true, 'altText'=>'Image placeholder — replace before publishing'];
        }
        return ['items'=>$items, 'instructions'=>'Use the URL in a native image element with the returned dimensions. No attachment ID exists: never invent one or re-import these bundled files. Keep the intended crop and describe the required replacement in the handoff.'];
    }

    public static function inspect(int $id): array|\WP_Error
    {
        if (!current_user_can('upload_files') || !current_user_can('read_post', $id)) return new \WP_Error('media_permission', 'This image is not accessible to the current user.', ['status'=>403]);
        if (get_post_type($id) !== 'attachment') return new \WP_Error('media_missing', 'Select an existing image attachment.', ['status'=>404]);
        $root = realpath(wp_get_upload_dir()['basedir']);
        $file = realpath((string) get_attached_file($id));
        if (!$root || !$file || !is_file($file) || !is_readable($file) || !str_starts_with(wp_normalize_path($file), rtrim(wp_normalize_path($root), '/').'/')) return new \WP_Error('media_unavailable', 'No local image is available for inspection. Use a placeholder if it cannot be visually inspected.', ['status'=>422]);
        $size = wp_getimagesize($file);
        $mime = wp_get_image_mime($file);
        $preview = false;
        // Inspect an existing uncropped derivative when the original exceeds the transfer budget.
        // Metadata never grants filesystem access: resolve and validate every candidate again.
        if ($size && in_array($mime, ['image/jpeg','image/png','image/webp','image/gif'], true) && ($size[0]*$size[1]>32000000 || filesize($file)>8000000)) {
            $metadata = wp_get_attachment_metadata($id);
            foreach (['large', 'medium_large', '1536x1536', 'medium'] as $name) {
                $filename = $metadata['sizes'][$name]['file'] ?? null;
                if (!is_string($filename) || basename($filename) !== $filename || str_contains($filename, '\\')) continue;
                $candidate = realpath(dirname($file).'/'.$filename);
                if (!$candidate || !is_file($candidate) || !is_readable($candidate) || !str_starts_with(wp_normalize_path($candidate), rtrim(wp_normalize_path($root), '/').'/') || filesize($candidate)>8000000) continue;
                $dimensions = wp_getimagesize($candidate);
                $type = wp_get_image_mime($candidate);
                if (!$dimensions || !in_array($type, ['image/jpeg','image/png','image/webp','image/gif'], true) || $dimensions[0]*$dimensions[1]>32000000 || abs(($dimensions[0]/$dimensions[1])/($size[0]/$size[1])-1)>0.02) continue;
                $file=$candidate; $size=$dimensions; $mime=$type; $preview=true;
                break;
            }
        }
        if (!$size || !in_array($mime, ['image/jpeg','image/png','image/webp','image/gif'], true) || $size[0]*$size[1]>32000000 || filesize($file)>8000000) return new \WP_Error('media_inspection_limit', 'This image exceeds the inspection limits or has an unsupported format. Use a smaller library image or a placeholder.', ['status'=>422]);
        // A PNG inspection copy opens in native viewers on Windows even without a WebP codec.
        // Prefer WordPress's proportional derivative to decoding a large original into PHP memory.
        if ($mime === 'image/webp' && function_exists('imagecreatefromwebp') && function_exists('imagepng')) {
            $source = $file;
            $metadata = wp_get_attachment_metadata($id);
            $name = $metadata['sizes']['medium_large']['file'] ?? null;
            if (is_string($name) && basename($name) === $name && !str_contains($name, chr(92))) {
                $candidate = realpath(dirname($file).'/'.$name);
                if ($candidate && is_file($candidate) && is_readable($candidate) && str_starts_with(wp_normalize_path($candidate), rtrim(wp_normalize_path($root), '/').'/')) {
                    $dims = wp_getimagesize($candidate);
                    if ($dims && $dims[0] > 0 && $dims[1] > 0 && abs(($dims[0]/$dims[1])/($size[0]/$size[1])-1) <= 0.02 && wp_get_image_mime($candidate) === 'image/webp') $source = $candidate;
                }
            }
            $dims = wp_getimagesize($source);
            if ($dims && max($dims[0], $dims[1]) <= 2048 && filesize($source) <= 8000000) {
                $image = @imagecreatefromwebp($source);
                if ($image !== false) {
                    $scale = min(1, 768 / max($dims[0], $dims[1]));
                    $width = max(1, (int) round($dims[0] * $scale));
                    $height = max(1, (int) round($dims[1] * $scale));
                    $canvas = imagecreatetruecolor($width, $height);
                    imagealphablending($canvas, false);
                    imagesavealpha($canvas, true);
                    if (imagecopyresampled($canvas, $image, 0, 0, 0, 0, $width, $height, $dims[0], $dims[1])) {
                        ob_start();
                        try {
                            $ok = imagepng($canvas);
                            $png = ob_get_contents();
                        } finally { ob_end_clean(); }
                        if ($ok && is_string($png) && $png !== '') return ['attachmentId'=>$id, 'url'=>wp_get_attachment_url($id), 'width'=>$width, 'height'=>$height, 'mimeType'=>'image/png', 'preview'=>true, 'content'=>base64_encode($png)];
                    }
                }
            }
        }
        $bytes = file_get_contents($file, false, null, 0, 8000001);
        if ($bytes === false || $bytes === '' || strlen($bytes)>8000000) return new \WP_Error('media_unavailable', 'The image could not be read within the inspection limit.', ['status'=>422]);
        return ['attachmentId'=>$id, 'url'=>wp_get_attachment_url($id), 'width'=>$size[0], 'height'=>$size[1], 'mimeType'=>$mime, 'preview'=>$preview, 'content'=>base64_encode($bytes)];
    }
}
