export const GAME_MEMORY_MIB = 3584;
export const JAVA_HEAP_MIB = 2816;
export const JAVA_STARTUP = `java -Xms256M -Xmx${JAVA_HEAP_MIB}M -jar server.jar --nogui`;
