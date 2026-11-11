<?php
// Run from /var/www/pterodactyl as root after the pinned Panel migrations.
require '/var/www/pterodactyl/vendor/autoload.php';
$app = require '/var/www/pterodactyl/bootstrap/app.php';
$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();
$cfg = json_decode(file_get_contents('/etc/phirmy/bootstrap.json'), true, flags: JSON_THROW_ON_ERROR);

function ensureUser(string $email, string $username, bool $admin, string $password) {
    $u = Pterodactyl\Models\User::where('email', $email)->first();
    if ($u) return $u;
    return app(Pterodactyl\Services\Users\UserCreationService::class)->handle([
        'email'=>$email, 'username'=>$username, 'name_first'=>'Phirmy', 'name_last'=>$admin?'Administrator':'Service',
        'password'=>$password, 'root_admin'=>$admin, 'language'=>'en',
    ]);
}
$admin=ensureUser($cfg['ADMIN_EMAIL'],'phirmy-admin',true,$cfg['PANEL_ADMIN_PASSWORD']);
$owner=ensureUser('hosting-service@phirmy.com','phirmy-service',false,bin2hex(random_bytes(32)));
$location=Pterodactyl\Models\Location::firstOrCreate(['short'=>'azure-01'],['long'=>'Azure Phirmy primary node']);
$node=Pterodactyl\Models\Node::where('name','node1')->first();
if (!$node) $node=app(Pterodactyl\Services\Nodes\NodeCreationService::class)->handle([
    'name'=>'node1','location_id'=>$location->id,'fqdn'=>'node1.phirmy.com','scheme'=>'https','behind_proxy'=>true,
    'public'=>false,'memory'=>7168,'memory_overallocate'=>500,'disk'=>24576,'disk_overallocate'=>0,
    'daemonBase'=>'/srv/phirmy-worlds','daemonSFTP'=>2022,'daemonListen'=>443,'upload_size'=>10,
]);
for($i=0;$i<12;$i++)foreach([25565+$i,19132+$i] as $port) {
    Pterodactyl\Models\Allocation::firstOrCreate(['node_id'=>$node->id,'ip'=>'10.0.0.7','port'=>$port],['ip_alias'=>'mc.phirmy.com']);
}
$nest=Pterodactyl\Models\Nest::where('name','Minecraft')->firstOrFail();
$egg=Pterodactyl\Models\Egg::where('name','Phirmy Crossplay')->first();
if(!$egg) {
    $egg=new Pterodactyl\Models\Egg();
    $egg->forceFill([
      'uuid'=>(string)Illuminate\Support\Str::uuid(),'nest_id'=>$nest->id,'author'=>'support@phirmy.com',
      'name'=>'Phirmy Crossplay','description'=>'Managed Paper / Geyser / Floodgate, trusted host preparation, fixed resource policy.',
      'features'=>['eula'],'docker_images'=>['Java 25'=>'ghcr.io/pterodactyl/yolks@sha256:b49e026e9a1a7ea6be242d1dc8053c591e798f78e7c801bd23880e577cc81e89'],
      'startup'=>'java -Xms256M -Xmx2816M -jar server.jar --nogui',
      'config_files'=>json_encode(['server.properties'=>['parser'=>'properties','find'=>['server-ip'=>'0.0.0.0','server-port'=>'{{server.build.default.port}}']]]),
      'config_startup'=>json_encode(['done'=>')! For help, type']), 'config_logs'=>json_encode(['custom'=>false,'location'=>'logs/latest.log']),
      'config_stop'=>'stop','script_container'=>'ghcr.io/pterodactyl/installers:alpine','script_entry'=>'ash',
      'script_install'=>"#!/bin/ash\nset -eu\necho 'Runtime is prepared by the trusted Phirmy host helper.'\n",
    ]);
    $egg->save();
}
$egg->forceFill(['docker_images'=>['Java 25'=>'ghcr.io/pterodactyl/yolks@sha256:b49e026e9a1a7ea6be242d1dc8053c591e798f78e7c801bd23880e577cc81e89']])->save();
$keyfile='/etc/phirmy/engine-keys.json';
if(!file_exists($keyfile)) {
    $application=app(Pterodactyl\Services\Api\KeyCreationService::class)->setKeyType(Pterodactyl\Models\ApiKey::TYPE_APPLICATION)->handle(
        ['user_id'=>$admin->id,'memo'=>'Phirmy lifecycle worker','allowed_ips'=>['127.0.0.1']],
        ['r_servers'=>3,'r_nodes'=>1,'r_allocations'=>1,'r_nests'=>1,'r_eggs'=>1]
    );
    $client=app(Pterodactyl\Services\Api\KeyCreationService::class)->setKeyType(Pterodactyl\Models\ApiKey::TYPE_ACCOUNT)->handle(
        ['user_id'=>$owner->id,'memo'=>'Phirmy runtime control','allowed_ips'=>['127.0.0.1']]
    );
    file_put_contents($keyfile,json_encode([
      'application'=>$application->identifier.decrypt($application->token),
      'client'=>$client->identifier.decrypt($client->token),'owner'=>$owner->id,'egg'=>$egg->id,'node'=>$node->id,
    ],JSON_PRETTY_PRINT));chmod($keyfile,0600);
}
$config=$node->getConfiguration();
$config['api']['host']='127.0.0.1';$config['api']['port']=8080;$config['api']['ssl']['enabled']=false;
$config['api']['disable_remote_download']=true;
$config['system']['sftp']=['bind_address'=>'127.0.0.1','bind_port'=>2022,'read_only'=>true];
$config['system']['crash_detection']=['enabled'=>false,'detect_clean_exit_as_crash'=>false];
$config['docker']=[
  'network'=>['interface'=>'172.30.0.1','name'=>'phirmy_nw','network_mode'=>'phirmy_nw','enable_icc'=>false,
    'interfaces'=>['v4'=>['subnet'=>'172.30.0.0/24','gateway'=>'172.30.0.1']]],
  'container_pid_limit'=>256,'installer_limits'=>['memory'=>2304,'cpu'=>100],
  'overhead'=>['override'=>true,'default_multiplier'=>1.0],
  'log_config'=>['type'=>'local','config'=>['max-size'=>'5m','max-file'=>'2']],
];
file_put_contents('/etc/pterodactyl/config.yml',Symfony\Component\Yaml\Yaml::dump($config,8,2,Symfony\Component\Yaml\Yaml::DUMP_EMPTY_ARRAY_AS_SEQUENCE));
chmod('/etc/pterodactyl/config.yml',0600);
echo "Panel administrator, service owner, node, allocations, egg, and private API keys configured.\n";
