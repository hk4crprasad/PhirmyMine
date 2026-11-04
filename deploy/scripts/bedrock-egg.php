<?php

require '/var/www/pterodactyl/vendor/autoload.php';
$app = require '/var/www/pterodactyl/bootstrap/app.php';
$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();

$java = Pterodactyl\Models\Egg::where('name', 'Phirmy Crossplay')->firstOrFail();
$egg = Pterodactyl\Models\Egg::where('name', 'Phirmy Bedrock')->first();
if (!$egg) {
    $egg = $java->replicate();
    $egg->uuid = (string) Illuminate\Support\Str::uuid();
}

$images = json_decode(file_get_contents('/etc/phirmy/runtime-images.json'), true);
$egg->name = 'Phirmy Bedrock';
$egg->description = 'Managed native Bedrock, fixed allocations, resource-limited Wings container.';
$egg->startup = 'bash .phirmy/launch.sh';
$egg->docker_images = ['Bedrock base' => $images['21']];
$egg->config_startup = json_encode(['done' => 'Server started']);
$egg->config_files = '{}';
$egg->save();

$java->docker_images = array_combine(
    array_map(fn ($version) => 'Java ' . $version, array_keys($images)),
    array_values($images)
);
$java->save();

$file = '/etc/phirmy/engine-keys.json';
$keys = json_decode(file_get_contents($file), true);
$keys['bedrock_egg'] = $egg->id;
file_put_contents($file, json_encode($keys, JSON_PRETTY_PRINT));
chmod($file, 0600);

echo "Managed Java images and native Bedrock template configured.\n";
