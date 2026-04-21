require('dotenv').config(); 
const express = require('express');
const http = require('http');
const { Server } = require("socket.io");
const cors = require('cors');
const { Connection, Keypair, PublicKey, Transaction, sendAndConfirmTransaction } = require('@solana/web3.js');
const { getAssociatedTokenAddress, createTransferInstruction, getOrCreateAssociatedTokenAccount } = require('@solana/spl-token');

// --- IMPORT DATABASE ---
const DB = require('./database');

// --- CONFIGURATION ---
const RPC_URL = process.env.RPC_URL || "https://mainnet.helius-rpc.com/?api-key=b96142e2-9a47-4acf-a4d1-be5e2f166aba";
const SOLANA_CONNECTION = new Connection(RPC_URL, "confirmed");
const XERIS_MINT = new PublicKey(process.env.XERIS_MINT || "9ezFthWrDUpSSeMdpLW6SDD9TJigHdc4AuQ5QN5bpump");

// --- POOL WALLETS (One per tier) ---
let poolWallets = {
    junior: null,
    elite: null,
    master: null
};

// Load Pool Wallets (suppress detailed errors in production)
try {
    const secretKeyArray = JSON.parse(process.env.POOL_SECRET_KEY_JUNIOR || process.env.POOL_SECRET_KEY);
    poolWallets.junior = Keypair.fromSecretKey(new Uint8Array(secretKeyArray));
    console.log("✅ JUNIOR POOL WALLET LOADED");
} catch (e) {
    console.error("❌ Junior pool wallet not configured");
}

try {
    const secretKeyArray = JSON.parse(process.env.POOL_SECRET_KEY_ELITE);
    poolWallets.elite = Keypair.fromSecretKey(new Uint8Array(secretKeyArray));
    console.log("✅ ELITE POOL WALLET LOADED");
} catch (e) {
    // Silent in production - elite tier locked anyway
}

try {
    const secretKeyArray = JSON.parse(process.env.POOL_SECRET_KEY_MASTER);
    poolWallets.master = Keypair.fromSecretKey(new Uint8Array(secretKeyArray));
    console.log("✅ MASTER POOL WALLET LOADED");
} catch (e) {
    // Silent in production - master tier locked anyway
}

const app = express();
app.use(cors());

// --- RATE LIMITING FOR SOCKET CONNECTIONS ---
const connectionAttempts = new Map(); // IP -> { count, lastReset }
const RATE_LIMIT_WINDOW = 60000; // 1 minute
const MAX_CONNECTIONS_PER_WINDOW = 30; // Max 30 connection attempts per minute per IP (was 10)
const MAX_EVENTS_PER_SECOND = 60; // Max socket events per second (was 30)

function getRateLimitKey(socket) {
    return socket.handshake.headers['x-forwarded-for']?.split(',')[0] || 
           socket.handshake.address || 
           'unknown';
}

function checkConnectionRateLimit(ip) {
    const now = Date.now();
    const record = connectionAttempts.get(ip);
    
    if (!record || now - record.lastReset > RATE_LIMIT_WINDOW) {
        connectionAttempts.set(ip, { count: 1, lastReset: now });
        return true;
    }
    
    if (record.count >= MAX_CONNECTIONS_PER_WINDOW) {
        return false;
    }
    
    record.count++;
    return true;
}

// Clean up old rate limit records every 5 minutes
setInterval(() => {
    const now = Date.now();
    for (const [ip, record] of connectionAttempts.entries()) {
        if (now - record.lastReset > RATE_LIMIT_WINDOW * 2) {
            connectionAttempts.delete(ip);
        }
    }
}, 300000);

const server = http.createServer(app);
const io = new Server(server, {
    cors: { origin: "*", methods: ["GET", "POST"] },
    // Connection rate limiting
    allowRequest: (req, callback) => {
        const ip = req.headers['x-forwarded-for']?.split(',')[0] || req.socket.remoteAddress;
        if (checkConnectionRateLimit(ip)) {
            callback(null, true);
        } else {
            console.log(`🚫 Rate limited connection from ${ip}`);
            callback('Rate limited', false);
        }
    }
});

// --- CONSTANTS ---
const WORLD_SIZE = 5000;
const TICK_RATE = 15; 
const FOOD_COUNT = 2500; 
const LOBBY_WAIT_TIME = 120; 
const MAX_PLAYERS_PER_ROOM = 100;

// --- TIER CONFIGURATION ---
const TIERS = {
    junior: { 
        name: 'Junior', 
        entryFee: 1000,
        poolWalletPublicKey: process.env.POOL_PUBLIC_KEY_JUNIOR || "A7PkyBP5biroz3gk6ZAhtDE5S9P6k3ztXxrYGMKCXZ9N"
    },
    elite: { 
        name: 'Elite', 
        entryFee: 5000,
        poolWalletPublicKey: process.env.POOL_PUBLIC_KEY_ELITE || "Asbvw2K4Wc7Ed4J6KNKdnjkWJbfhqwFbhAJAJ9WUYEvp"
    },
    master: { 
        name: 'Master', 
        entryFee: 10000,
        poolWalletPublicKey: process.env.POOL_PUBLIC_KEY_MASTER || "FaC59DzZBT1d2vAzbT2GHvz9R7znDo9zvpqZEbSNwU4n"
    }
};

// --- STORE CATALOG ---
const SHOP_CATALOG = {
    'skin_default': { name: 'Standard Issue', price: 0, texture: 'skin_default' },
    'skin_copper': { name: 'Copper', price: 2500, texture: 'skin_copper' },
    'skin_hydro': { name: 'Hydro Cell', price: 2500, texture: 'skin_hydro' },
    'skin_terra': { name: 'Terra', price: 2500, texture: 'skin_terra'},
    'skin_skull': { name: 'Skull', price: 2500, texture: 'skin_skull'},
    'skin_solar': { name: 'Solar Power', price: 5000, texture: 'skin_solar'},
    'skin_rose' : { name: 'Rose', price: 5000, texture: 'skin_rose'},
    'skin_chrome': { name: 'Chrome Drip', price: 5000, texture: 'skin_chrome'},
    'skin_chainwhip': { name: 'Chain Whip', price: 5000, texture: 'skin_chainwhip'},
    'skin_bio': { name: 'Bio Synth', price: 5000, texture: 'skin_bio_synth' },
    'skin_ghost': { name: 'Ghost', price: 7500, texture: 'skin_ghost'},
    'skin_nebula': { name: 'Nebula Void', price: 7500, texture: 'skin_nebula'},
    'skin_biomass': { name: 'Biomass', price: 7500, texture: 'skin_biomass'},
    'skin_waka': { name: 'Waka', price: 10000, texture: 'skin_waka'},
    'skin_xeris': { name: 'Xeris', price: 10000, texture: 'skin_xeris'},
    'skin_carbon': { name: 'Xeris Carbon', price: 10000, texture: 'skin_carbon'},
    'skin_diamondvoid': { name: 'Diamond Void', price: 1000000, texture: 'skin_diamondvoid'},
    'skin_destroyer': {name: 'Destroyer', price: 1000000, texture: 'skin_destroyer'},
    'skin_gold': { name: 'Golden God', price: 1000000, texture: 'skin_gold'},
};

const TRAIL_CATALOG = {
    'trail_default': { name: 'Engine Exhaust', price: 0, color: 0xffaa00, style: 'default' },
    'trail_fire': { name: 'Inferno', price: 3000, color: 0xff4400, style: 'fire' },
    'trail_ice': { name: 'Frostbite', price: 4000, color: 0x00ffff, style: 'ice' },
    'trail_matrix': { name: 'The Code', price: 5000, color: 0x00ff00, style: 'matrix' },
    'trail_void': { name: 'Dark Matter', price: 75000, color: 0x9900ff, style: 'void' },
    'trail_rainbow': { name: 'Nyan', price: 10000, color: 0xffffff, style: 'rainbow' },
};

// --- UTILITIES ---
const Util = {
    randomInt: (min, max) => Math.floor(Math.random() * (max - min + 1)) + min,
    distance: (x1, y1, x2, y2) => Math.sqrt((x2-x1)**2 + (y2-y1)**2),
};

// --- PAYOUT LOGIC ---
const PAYOUT_RATES = [
    0.18, 0.12, 0.103, 0.08, 0.065, 0.055, 0.045, 0.04, 0.035, 0.03,
    0.025, 0.022, 0.02, 0.018, 0.016, 0.014, 0.012, 0.011, 0.01, 0.009
];

async function distributePrizes(winner, deadPlayers, totalParticipants, tier) {
    console.log(`🏆 [PAYOUT] Match End | Tier: ${tier} | Players: ${totalParticipants}`);
    
    const rankings = [winner, ...deadPlayers.reverse()];
    const poolWallet = poolWallets[tier];
    
    if (!poolWallet) {
        console.log(`⚠️ No Pool Wallet for tier ${tier}. Skipping payout.`);
        return;
    }

    // Build the transaction first
    let transaction;
    let poolTokenAccount;
    
    try {
        poolTokenAccount = await getOrCreateAssociatedTokenAccount(
            SOLANA_CONNECTION, poolWallet, XERIS_MINT, poolWallet.publicKey
        );
        
        console.log(`💰 Pool Token Account: ${poolTokenAccount.address.toString()}`);
        console.log(`💰 Pool Balance: ${Number(poolTokenAccount.amount) / 1e6} XERIS`);
        
        if (Number(poolTokenAccount.amount) <= 0) {
            console.log(`⚠️ Pool is empty. Skipping payout.`);
            return;
        }
        
        const entryFee = TIERS[tier].entryFee;
        const roomPrizePoolUI = totalParticipants * entryFee * 0.91;
        const decimals = 10 ** 6;
        
        console.log(`💰 Room Prize Pool: ${roomPrizePoolUI} XERIS`);
        
        transaction = new Transaction();
        const payoutCount = Math.min(rankings.length, 20);
        const sumOfAvailableRates = PAYOUT_RATES.slice(0, payoutCount).reduce((a, b) => a + b, 0);

        console.log(`📊 Paying out to ${payoutCount} players...`);

        for (let i = 0; i < payoutCount; i++) {
            const player = rankings[i];
            const baseRate = PAYOUT_RATES[i];
            
            if (!player || !player.walletAddress) {
                console.log(`   Rank #${i+1}: Skipping - no wallet address`);
                continue;
            }
            
            const finalRate = (totalParticipants < 20) ? (baseRate / sumOfAvailableRates) : baseRate;
            const amount = BigInt(Math.floor(roomPrizePoolUI * finalRate * decimals));

            if (amount > 0n) {
                try {
                    const playerPublicKey = new PublicKey(player.walletAddress);
                    const playerTokenAccount = await getAssociatedTokenAddress(XERIS_MINT, playerPublicKey);
                    
                    transaction.add(createTransferInstruction(
                        poolTokenAccount.address,
                        playerTokenAccount,
                        poolWallet.publicKey,
                        amount
                    ));
                    
                    console.log(`   Rank #${i+1} ${player.username}: ${Number(amount) / 1e6} XERIS (${(finalRate * 100).toFixed(1)}%)`);
                } catch (playerErr) {
                    console.error(`   ❌ Error adding player ${player.username} to transaction:`, playerErr.message);
                }
            }
        }
    } catch (e) {
        console.error(`❌ ${tier.toUpperCase()} PAYOUT BUILD ERROR:`, e.message);
        return;
    }

    if (!transaction || transaction.instructions.length === 0) {
        console.log(`⚠️ No valid transfers to send.`);
        return;
    }

    // RETRY LOGIC
    const MAX_RETRIES = 3;
    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
        try {
            console.log(`🚀 [Attempt ${attempt}/${MAX_RETRIES}] Sending ${tier.toUpperCase()} Payout...`);
            const signature = await sendAndConfirmTransaction(SOLANA_CONNECTION, transaction, [poolWallet]);
            console.log(`✅ ${tier.toUpperCase()} PAYOUT COMPLETE!`);
            console.log(`   Signature: ${signature}`);
            return; // Success
        } catch (e) {
            console.error(`❌ [Attempt ${attempt}/${MAX_RETRIES}] PAYOUT FAILED:`, e.message);
            if (attempt < MAX_RETRIES) {
                const delay = attempt * 2000;
                await new Promise(r => setTimeout(r, delay));
            } else {
                console.error(`❌ ${tier.toUpperCase()} PAYOUT FAILED after ${MAX_RETRIES} attempts.`);
            }
        }
    }
}

// --- CLASS: GAME ROOM ---
class GameRoom {
    constructor(roomId, tier) {
        this.id = roomId;
        this.tier = tier;
        this.tierConfig = TIERS[tier];
        this.players = {};
        this.foodItems = {};
        this.foodIdCounter = 0;
        this.deadPlayers = [];
        this.gameState = 'WAITING';
        this.lobbyTimer = LOBBY_WAIT_TIME;
        this.foodChanges = { add: [], remove: [] };
        this.readyPlayers = new Set(); // Track players who clicked ready
        
        for (let i = 0; i < FOOD_COUNT; i++) this.spawnFood();
        this.foodChanges.add = []; 

        this.interval = setInterval(() => this.update(), 1000 / TICK_RATE);
        console.log(`✅ Room Created: ${this.id} (${this.tierConfig.name} - ${this.tierConfig.entryFee} XERIS)`);
    }

    spawnFood() {
        const id = `food_${this.foodIdCounter++}`;
        const foodObj = {
            id: id,
            x: Util.randomInt(-WORLD_SIZE + 50, WORLD_SIZE - 50),
            y: Util.randomInt(-WORLD_SIZE + 50, WORLD_SIZE - 50)
        };
        this.foodItems[id] = foodObj;
        this.foodChanges.add.push(foodObj);
        return foodObj;
    }

    addPlayer(socket, username, walletAddress, activeSkin, activeTrail) {
        const startX = Util.randomInt(-500, 500);
        const startY = Util.randomInt(-500, 500);
        
        let texture = 'skin_default'; 
        if (activeSkin && SHOP_CATALOG[activeSkin]) texture = SHOP_CATALOG[activeSkin].texture;

        this.players[socket.id] = new ServerSnake(socket.id, startX, startY, username, walletAddress, texture);
        this.players[socket.id].activeTrail = activeTrail || 'trail_default';

        socket.join(this.id);
        socket.emit('joined', { 
            id: socket.id, 
            x: startX, 
            y: startY, 
            food: this.foodItems,
            tier: this.tier,
            tierName: this.tierConfig.name,
            entryFee: this.tierConfig.entryFee
        });
    }

    removePlayer(socketId) {
        const p = this.players[socketId];
        if (p) {
            console.log(`🗑️ removePlayer called for ${p.username} (game state: ${this.gameState})`);
            if (this.gameState === 'ACTIVE') this.deadPlayers.push(p); 
            delete this.players[socketId];
            io.to(this.id).emit('playerLeft', socketId);
        }
    }
    
    startDisconnectGracePeriod(socketId) {
        const player = this.players[socketId];
        if (!player) return;
        
        if (!this.pendingReconnects) this.pendingReconnects = {};
        
        const walletAddress = player.walletAddress;
        console.log(`⏳ Player disconnected, grace period started: ${player.username} (10s to reconnect)`);
        
        this.pendingReconnects[walletAddress] = {
            snake: player,
            socketId: socketId,
            timeout: setTimeout(() => {
                console.log(`❌ Grace period expired for ${player.username} (game state: ${this.gameState})`);
                delete this.pendingReconnects[walletAddress];
                if (this.gameState === 'ACTIVE') {
                    console.log(`💀 ${player.username} GRACE PERIOD DEATH`);
                    this.deadPlayers.push(player);
                    this.dropFoodOnDeath(player);
                }
                io.to(this.id).emit('playerLeft', socketId);
            }, 10000) 
        };
        delete this.players[socketId];
    }

    handleInput(socketId, input) {
        const p = this.players[socketId];
        if (p) {
            p.targetAngle = input.angle;
            p.isBoosting = input.isBoosting;
        }
    }
    
    updatePlayerSkin(socketId, skinId) {
        if (this.players[socketId] && SHOP_CATALOG[skinId]) {
            this.players[socketId].texture = SHOP_CATALOG[skinId].texture;
        }
    }   

    checkCollisions() {
        for (const idA in this.players) {
            const snakeA = this.players[idA];
            if (snakeA.isDead) continue;

            for (const idB in this.players) {
                if (idA === idB) continue; 
                const snakeB = this.players[idB];
                if (snakeB.isDead) continue;

                const headDist = Util.distance(snakeA.x, snakeA.y, snakeB.x, snakeB.y);
                if (headDist < 20) {
                    snakeA.isDead = true;
                    snakeA.deathReason = `HEAD-ON with ${snakeB.username}`;
                    snakeB.isDead = true;
                    snakeB.deathReason = `HEAD-ON with ${snakeA.username}`;
                    break;
                }

                for (let i = 0; i < snakeB.trail.length; i++) {
                    const segment = snakeB.trail[i];
                    const dist = Util.distance(snakeA.x, snakeA.y, segment.x, segment.y);
                    
                    if (dist < 14) {
                        snakeA.isDead = true; 
                        snakeA.deathReason = `HIT ${snakeB.username}'s body`;
                        break;
                    }
                }
                if (snakeA.isDead) break;
            }
        }
    }
    
    checkPendingCollisions() {
        if (!this.pendingReconnects) return;
        
        for (const idA in this.players) {
            const snakeA = this.players[idA];
            if (snakeA.isDead) continue;
            
            for (const walletAddr in this.pendingReconnects) {
                const pending = this.pendingReconnects[walletAddr];
                const snakeB = pending.snake;
                if (snakeB.isDead) continue;
                
                for (let i = 0; i < snakeB.trail.length; i++) {
                    const segment = snakeB.trail[i];
                    const dist = Util.distance(snakeA.x, snakeA.y, segment.x, segment.y);
                    
                    if (dist < 18) {
                        snakeA.isDead = true;
                        snakeA.deathReason = `HIT disconnected ${snakeB.username}'s body`;
                        break;
                    }
                }
                
                const headDist = Util.distance(snakeA.x, snakeA.y, snakeB.x, snakeB.y);
                if (headDist < 20) {
                    snakeA.isDead = true;
                    snakeA.deathReason = `HEAD-ON with disconnected ${snakeB.username}`;
                    snakeB.isDead = true;
                    snakeB.deathReason = `HEAD-ON with ${snakeA.username}`;
                    
                    clearTimeout(pending.timeout);
                    this.deadPlayers.push(snakeB);
                    this.dropFoodOnDeath(snakeB);
                    delete this.pendingReconnects[walletAddr];
                }
                
                if (snakeA.isDead) break;
            }
        }
    }

    dropFoodOnDeath(snake) {
        const dropAmount = snake.score;
        const itemsToDrop = Math.floor(dropAmount / 10);
    
        let dropped = 0;
        for (let i = 0; i < snake.trail.length && dropped < itemsToDrop; i++) {
            const segment = snake.trail[i];
            const id = `food_drop_${this.foodIdCounter++}`;
            const foodObj = {
                id: id,
                x: segment.x + (Math.random() * 30 - 15), 
                y: segment.y + (Math.random() * 30 - 15)
            };
        
            this.foodItems[id] = foodObj;
            this.foodChanges.add.push(foodObj);
            dropped++;
        }
        
        while (dropped < itemsToDrop) {
            const id = `food_drop_${this.foodIdCounter++}`;
            const foodObj = {
                id: id,
                x: snake.x + (Math.random() * 100 - 50),
                y: snake.y + (Math.random() * 100 - 50)
            };
            this.foodItems[id] = foodObj;
            this.foodChanges.add.push(foodObj);
            dropped++;
        }
    }

    update() {
        const playerCount = Object.keys(this.players).length;
        const pendingCount = Object.keys(this.pendingReconnects || {}).length;
        const totalActive = playerCount + pendingCount;

        if (this.gameState === 'WAITING') {
            if (playerCount >= MAX_PLAYERS_PER_ROOM) {
                this.startGame();
            } else if (playerCount >= 2) {
                // Check if all players are ready - skip to 10 seconds
                if (this.readyPlayers.size === playerCount && this.readyPlayers.size >= 2 && this.lobbyTimer > 10) {
                    console.log(`🎮 All ${playerCount} players ready! Skipping to 10s countdown`);
                    this.lobbyTimer = 10;
                    io.to(this.id).emit('allPlayersReady');
                }
                this.lobbyTimer -= (1 / TICK_RATE);
                if (this.lobbyTimer <= 0) this.startGame();
            } else {
                this.lobbyTimer = LOBBY_WAIT_TIME;
                this.readyPlayers.clear(); // Reset ready status when only 1 player
            }
        }

        if (this.gameState === 'ACTIVE') {
            this.checkCollisions();
            this.checkPendingCollisions();

            if (totalActive === 1 && playerCount === 1) {
                const winnerId = Object.keys(this.players)[0];
                const winner = this.players[winnerId];
                const totalParticipants = Object.keys(this.players).length + this.deadPlayers.length;
                distributePrizes(winner, this.deadPlayers, totalParticipants, this.tier);
                this.resetRound(`WINNER: ${winner.username}`);
            }
            else if (totalActive === 0) {
                this.resetRound();
            }
        }

        const pack = [];
        const leaderboard = []; 

        for (const id in this.players) {
            const snake = this.players[id];
            snake.update(this.gameState, WORLD_SIZE);
            
            if (snake.isDead) {
                // Log the death with reason
                if (snake.deathReason) {
                    console.log(`💀 ${snake.username} ${snake.deathReason}`);
                } else {
                    console.log(`💀 ${snake.username} died (unknown reason)`);
                }
                
                if (this.gameState === 'ACTIVE') {
                    this.deadPlayers.push(snake);
                    this.dropFoodOnDeath(snake);
                }
                delete this.players[id];
                io.to(this.id).emit('playerDied', id);
                continue;
            }

            if (this.gameState === 'ACTIVE') {
                for (const foodId in this.foodItems) {
                    const f = this.foodItems[foodId];
                    const hitRadius = 40 + (snake.score / 500); 
                    if (Util.distance(snake.x, snake.y, f.x, f.y) < hitRadius) {
                        snake.score += 10;
                        delete this.foodItems[foodId];
                        this.foodChanges.remove.push(foodId);
                        this.spawnFood();
                    }
                }
            }

            pack.push({
                id: snake.id,
                x: Math.round(snake.x),
                y: Math.round(snake.y),
                angle: parseFloat(snake.angle.toFixed(2)), 
                trail: snake.trail.map(p => ({x: Math.round(p.x), y: Math.round(p.y)})),
                score: Math.floor(snake.score),
                username: snake.username,
                state: this.gameState,
                color: snake.texture,
                isBoosting: snake.isBoosting,
                trailId: snake.activeTrail 
            });

            leaderboard.push({ username: snake.username, score: Math.floor(snake.score) });
        }
        
        if (this.pendingReconnects) {
            for (const walletAddr in this.pendingReconnects) {
                const pending = this.pendingReconnects[walletAddr];
                const snake = pending.snake;
                if (snake.isDead) continue;
                
                pack.push({
                    id: pending.socketId + '_dc',
                    x: Math.round(snake.x),
                    y: Math.round(snake.y),
                    angle: parseFloat(snake.angle.toFixed(2)),
                    trail: snake.trail.map(p => ({x: Math.round(p.x), y: Math.round(p.y)})),
                    score: Math.floor(snake.score),
                    username: snake.username + ' (DC)',
                    state: this.gameState,
                    color: snake.texture
                });
                leaderboard.push({ username: snake.username, score: Math.floor(snake.score) });
            }
        }

        leaderboard.sort((a, b) => b.score - a.score);
        const top10 = leaderboard.slice(0, 10);

        io.to(this.id).emit('gameState', {
            players: pack,
            foodEvents: this.foodChanges, 
            leaderboard: top10,
            lobbyTime: Math.ceil(this.lobbyTimer), 
            state: this.gameState,
            tier: this.tier,
            tierName: this.tierConfig.name,
            readyCount: this.readyPlayers.size,
            totalPlayers: Object.keys(this.players).length
        });

        this.foodChanges = { add: [], remove: [] };
    }

    startGame() {
        this.gameState = 'ACTIVE';
        this.deadPlayers = [];
        this.readyPlayers.clear(); // Clear ready status when game starts
        io.to(this.id).emit('statusUpdate', `${this.tierConfig.name.toUpperCase()} MATCH STARTING!`);
    }

    resetRound(msg = '') {
        io.to(this.id).emit('roundReset', msg);
        this.gameState = 'WAITING';
        this.lobbyTimer = LOBBY_WAIT_TIME;
        this.deadPlayers = [];
        
        if (this.pendingReconnects) {
            for (const walletAddr in this.pendingReconnects) {
                clearTimeout(this.pendingReconnects[walletAddr].timeout);
            }
            this.pendingReconnects = {};
        }
        
        for (const id in this.players) {
            const p = this.players[id];
            p.x = Util.randomInt(-500, 500);
            p.y = Util.randomInt(-500, 500);
            p.score = 0;
            p.trail = [];
            p.isDead = false;
        }
        this.foodItems = {};
        this.foodChanges = { add: [], remove: [] };
        for (let i = 0; i < FOOD_COUNT; i++) this.spawnFood();
    }
}

// --- CLASS: SNAKE ---
class ServerSnake {
    constructor(id, x, y, username, walletAddress, texture) { 
        this.id = id;
        this.x = x;
        this.y = y;
        this.username = username;
        this.walletAddress = walletAddress; 
        this.texture = texture;
        this.angle = 0;
        this.targetAngle = 0;
        this.score = 0;
        this.isBoosting = false;
        this.isDead = false;
        this.trail = [{ x: x, y: y }]; 
    }

    update(gameState, worldSize) {
        if (this.isDead) return;

        let diff = this.targetAngle - this.angle;
        while (diff < -Math.PI) diff += Math.PI * 2;
        while (diff > Math.PI) diff -= Math.PI * 2;
        
        const turnSpeed = Math.max(0.1, 0.25 - (this.score / 15000));
        this.angle += diff * turnSpeed;

        let massFactor = (this.score <= 1000) ? 1 + (this.score / 600) : 1 + (1000 / 600) + (this.score - 1000) / 400;
        let baseSpeed = Math.max(5, 12 / massFactor);
        const canBoost = this.score >= 100;
        
        let speed = baseSpeed;
        if (this.isBoosting && canBoost) {
            speed = baseSpeed * 1.8; 
            if (gameState === 'ACTIVE') {
                // Boost drains faster at higher scores
                // Under 1000: drain 0.5 per tick
                // 1000-3000: drain 0.8 per tick  
                // 3000-5000: drain 1.2 per tick
                // 5000+: drain 1.5 per tick
                let drainRate = 0.5;
                if (this.score >= 5000) drainRate = 1.5;
                else if (this.score >= 3000) drainRate = 1.2;
                else if (this.score >= 1000) drainRate = 0.8;
                
                this.score -= drainRate;
            }
        } else {
            if (!canBoost) this.isBoosting = false;
        }

        this.x += Math.cos(this.angle) * speed;
        this.y += Math.sin(this.angle) * speed;

        if (Math.abs(this.x) > worldSize || Math.abs(this.y) > worldSize) {
            if (gameState === 'ACTIVE') {
                this.isDead = true;
                this.deathReason = `HIT BOUNDARY`;
            } else {
                this.angle += Math.PI; 
                this.x += Math.cos(this.angle) * 50; 
                this.y += Math.sin(this.angle) * 50;
            }
        }

        const lastPoint = this.trail[0];
        if (!lastPoint) {
            this.trail = [{ x: this.x, y: this.y }];
            return;
        }

        const dist = Util.distance(this.x, this.y, lastPoint.x, lastPoint.y);
        
        const currentScale = 0.6 + (this.score / 5000);
        const requiredGap = 14 * (currentScale / 0.6); 

        if (dist >= requiredGap) {
            this.trail.unshift({ x: Math.round(this.x), y: Math.round(this.y) });
            const maxSegments = 5 + Math.floor(this.score / 25); 
            while (this.trail.length > maxSegments) {
                this.trail.pop();
            }
        }
    }
}

// --- GLOBAL ROOM MANAGER (TIERED) ---
const rooms = {
    junior: {},
    elite: {},
    master: {}
};
let roomCounter = 1;

function findOrCreateRoom(tier) {
    if (!TIERS[tier]) {
        console.log(`⚠️ Invalid tier: ${tier}, defaulting to junior`);
        tier = 'junior';
    }
    
    console.log(`🔍 Looking for ${tier} room...`);
    console.log(`   Existing ${tier} rooms: ${Object.keys(rooms[tier]).length}`);
    
    let bestRoom = null;
    let bestPlayerCount = -1;
    
    for (const id in rooms[tier]) {
        const room = rooms[tier][id];
        const count = Object.keys(room.players).length;
        console.log(`   Room ${id}: state=${room.gameState}, players=${count}`);
        
        // Only consider WAITING rooms that aren't full
        if (room.gameState === 'WAITING' && count < MAX_PLAYERS_PER_ROOM) {
            // Prefer rooms with more players (so people get matched together)
            if (count > bestPlayerCount) {
                bestRoom = room;
                bestPlayerCount = count;
            }
        }
    }
    
    if (bestRoom) {
        console.log(`   ✅ Found existing room: ${bestRoom.id} (${bestPlayerCount} players)`);
        return bestRoom;
    }
    
    // Clean up empty WAITING rooms before creating new one
    for (const id in rooms[tier]) {
        const room = rooms[tier][id];
        const count = Object.keys(room.players).length;
        if (room.gameState === 'WAITING' && count === 0) {
            console.log(`   🧹 Deleting empty room: ${id}`);
            delete rooms[tier][id];
        }
    }
    
    const newId = `${tier}_room_${roomCounter++}`;
    console.log(`   🆕 Creating new room: ${newId}`);
    const newRoom = new GameRoom(newId, tier);
    rooms[tier][newId] = newRoom;
    return newRoom;
}

// --- SOCKET CONNECTION ---
io.on('connection', (socket) => {
    const ip = getRateLimitKey(socket);
    
    // Per-socket event rate limiting
    let eventCount = 0;
    let lastEventReset = Date.now();
    
    const checkEventRateLimit = () => {
        const now = Date.now();
        if (now - lastEventReset > 1000) {
            eventCount = 0;
            lastEventReset = now;
        }
        eventCount++;
        if (eventCount > MAX_EVENTS_PER_SECOND) {
            console.log(`🚫 Event rate limit exceeded for ${ip}`);
            return false;
        }
        return true;
    };
    
    // Input validation helpers
    const isValidWallet = (addr) => {
        return typeof addr === 'string' && addr.length >= 32 && addr.length <= 44 && /^[A-Za-z0-9]+$/.test(addr);
    };
    
    const isValidUsername = (name) => {
        return typeof name === 'string' && name.length > 0 && name.length <= 20;
    };
    
    const isValidTier = (tier) => {
        return ['junior', 'elite', 'master'].includes(tier);
    };
    
    socket.on('joinGame', async (data) => {
        if (!checkEventRateLimit()) return;
        if (!data || typeof data !== 'object') return;
        
        const { username, walletAddress, tier } = data;
        
        // Validate inputs
        if (!isValidWallet(walletAddress)) {
            console.log(`🚫 Invalid wallet address from ${ip}`);
            return;
        }
        if (!isValidUsername(username)) {
            console.log(`🚫 Invalid username from ${ip}`);
            return;
        }
        
        // Force junior tier during beta (ignore client tier selection)
        const selectedTier = 'junior';
        
        console.log(`🎮 Player joining: ${username} -> ${selectedTier} tier`);
        
        // Clean up any existing room membership first
        if (socket.roomId) {
            for (const tier in rooms) {
                if (rooms[tier][socket.roomId]) {
                    const oldRoom = rooms[tier][socket.roomId];
                    if (oldRoom.players[socket.id]) {
                        console.log(`🧹 Cleaning up old player state before rejoin`);
                        delete oldRoom.players[socket.id];
                        socket.leave(socket.roomId);
                    }
                    break;
                }
            }
            socket.roomId = null;
            socket.tier = null;
        }
        
        try {
            const playerRecord = await DB.getPlayer(walletAddress);
            const activeSkin = playerRecord.active_skin;
            const activeTrail = playerRecord.active_trail || 'trail_default'; 
            
            console.log(`🎨 Player skin: ${activeSkin}, trail: ${activeTrail}`);

            const room = findOrCreateRoom(selectedTier);
            socket.roomId = room.id;
            socket.tier = selectedTier;
            
            room.addPlayer(socket, username, walletAddress, activeSkin, activeTrail);
            
            socket.emit('inventoryData', { 
                owned: playerRecord.inventory,
                active: playerRecord.active_skin,
                activeTrail: activeTrail,
                catalog: SHOP_CATALOG,       
                trailCatalog: TRAIL_CATALOG  
            });
        } catch (err) {
            console.error(`❌ Error in joinGame:`, err.message);
        }
    });

    socket.on('getTiers', () => {
        if (!checkEventRateLimit()) return;
        const tierInfo = {};
        for (const [key, config] of Object.entries(TIERS)) {
            tierInfo[key] = {
                name: config.name,
                entryFee: config.entryFee,
                poolWallet: config.poolWalletPublicKey
            };
        }
        socket.emit('tierInfo', tierInfo);
    });

    socket.on('playerReady', () => {
        if (!checkEventRateLimit()) return;
        if (!socket.roomId) return;
        
        for (const tier in rooms) {
            if (rooms[tier][socket.roomId]) {
                const room = rooms[tier][socket.roomId];
                if (room.gameState === 'WAITING' && room.players[socket.id]) {
                    room.readyPlayers.add(socket.id);
                    const playerCount = Object.keys(room.players).length;
                    console.log(`✅ Player ready: ${room.players[socket.id].username} (${room.readyPlayers.size}/${playerCount})`);
                    
                    // Notify all players of ready status update
                    io.to(socket.roomId).emit('readyUpdate', {
                        readyCount: room.readyPlayers.size,
                        totalPlayers: playerCount,
                        playerId: socket.id
                    });
                }
                return;
            }
        }
    });

    socket.on('requestStore', async (walletAddress) => {
        if (!checkEventRateLimit()) return;
        if (!isValidWallet(walletAddress)) return;
        
        try {
            const playerRecord = await DB.getPlayer(walletAddress);
            const activeTrail = playerRecord.active_trail || 'trail_default';
            
            socket.emit('inventoryData', { 
                owned: playerRecord.inventory,
                active: playerRecord.active_skin,
                activeTrail: activeTrail,
                catalog: SHOP_CATALOG,       
                trailCatalog: TRAIL_CATALOG  
            });
        } catch (err) {
            console.error(`❌ Error in requestStore:`, err.message);
        }
    });

    socket.on('playerInput', (input) => {
        // Don't rate limit playerInput as heavily - it's sent every frame
        if (!socket.roomId || !input) return;
        
        // Validate input
        if (typeof input.angle !== 'number' || isNaN(input.angle)) return;
        if (typeof input.isBoosting !== 'boolean') input.isBoosting = false;
        
        // Clamp angle to valid range
        input.angle = Math.max(-Math.PI, Math.min(Math.PI * 2, input.angle));
        
        for (const tier in rooms) {
            if (rooms[tier][socket.roomId]) {
                rooms[tier][socket.roomId].handleInput(socket.id, input);
                return;
            }
        }
    });

    socket.on('equipItem', async (data) => {
        if (!checkEventRateLimit()) return;
        if (!data || !isValidWallet(data.walletAddress)) return;
        
        const { walletAddress, itemId } = data;
        
        // Validate itemId exists in catalog
        if (!SHOP_CATALOG[itemId]) {
            console.log(`🚫 Invalid skin itemId: ${itemId}`);
            return;
        }
        
        try {
            await DB.equipSkin(walletAddress, itemId);
            for (const tier in rooms) {
                if (rooms[tier][socket.roomId]) {
                    rooms[tier][socket.roomId].updatePlayerSkin(socket.id, itemId);
                    break;
                }
            }
            socket.emit('updateInventory', { active: itemId });
        } catch (err) {
            console.error(`❌ Error in equipItem:`, err.message);
        }
    });

    socket.on('equipTrail', async (data) => {
        if (!checkEventRateLimit()) return;
        if (!data || !isValidWallet(data.walletAddress)) return;
        
        const { walletAddress, itemId } = data;
        
        // Validate itemId exists in trail catalog
        if (!TRAIL_CATALOG[itemId]) {
            console.log(`🚫 Invalid trail itemId: ${itemId}`);
            return;
        }
        
        try {
            await DB.equipTrail(walletAddress, itemId); 
            
            for (const tier in rooms) {
                if (rooms[tier][socket.roomId]) {
                    const player = rooms[tier][socket.roomId].players[socket.id];
                    if (player) player.activeTrail = itemId;
                    break;
                }
            }
            socket.emit('updateInventory', { activeTrail: itemId });
        } catch (err) {
            console.error(`❌ Error in equipTrail:`, err.message);
        }
    });

    socket.on('verifyPurchase', async (data) => {
        if (!checkEventRateLimit()) return;
        if (!data || !isValidWallet(data.walletAddress)) return;
        
        const { walletAddress, signature, itemId } = data;
        
        // Validate signature format (base58, 64-88 chars)
        if (!signature || typeof signature !== 'string' || signature.length < 64 || signature.length > 90) {
            console.log(`🚫 Invalid signature format from ${ip}`);
            socket.emit('purchaseFailed', 'Invalid transaction signature');
            return;
        }
        
        // Validate itemId exists in either catalog
        if (!SHOP_CATALOG[itemId] && !TRAIL_CATALOG[itemId]) {
            console.log(`🚫 Invalid itemId in purchase: ${itemId}`);
            socket.emit('purchaseFailed', 'Invalid item');
            return;
        }
        
        console.log(`Verifying purchase ${itemId} for ${walletAddress.slice(0,8)}...`);
        
        let tx = null;
        const MAX_ATTEMPTS = 30;
        
        for (let i = 0; i < MAX_ATTEMPTS; i++) {
            try {
                tx = await SOLANA_CONNECTION.getTransaction(signature, { 
                    commitment: 'confirmed',
                    maxSupportedTransactionVersion: 0 
                });

                if (tx) {
                    console.log(`✅ Transaction found on attempt ${i+1}`);
                    break; 
                }
            } catch (e) { 
                console.log(`   RPC Error (attempt ${i+1}):`, e.message);
            }
            
            await new Promise(r => setTimeout(r, 2000)); 
        }

        if (!tx) {
            console.log(`❌ Transaction NOT found after ${MAX_ATTEMPTS} attempts.`);
            socket.emit('purchaseFailed', "Transaction took too long to verify. Please contact admin.");
            return;
        }

        try {
            const newInventory = await DB.addItem(walletAddress, itemId);
            
            // Check if it's a trail or skin and equip accordingly
            if (itemId.startsWith('trail_')) {
                await DB.equipTrail(walletAddress, itemId);
                for (const tier in rooms) {
                    if (rooms[tier][socket.roomId]) {
                        const player = rooms[tier][socket.roomId].players[socket.id];
                        if (player) player.activeTrail = itemId;
                        break;
                    }
                }
                socket.emit('purchaseSuccess', { owned: newInventory, activeTrail: itemId });
            } else {
                await DB.equipSkin(walletAddress, itemId);
                for (const tier in rooms) {
                    if (rooms[tier][socket.roomId]) {
                        rooms[tier][socket.roomId].updatePlayerSkin(socket.id, itemId);
                        break;
                    }
                }
                socket.emit('purchaseSuccess', { owned: newInventory, active: itemId });
            }
        } catch (e) {
            console.error("DB Write Error:", e);
            socket.emit('purchaseFailed', "Database Write Error");
        }
    });

    socket.on('leaveGame', () => {
        if (socket.roomId) {
            for (const tier in rooms) {
                if (rooms[tier][socket.roomId]) {
                    const room = rooms[tier][socket.roomId];
                    const player = room.players[socket.id];
                    if (player) {
                        console.log(`👋 Player left game: ${player.username} (game state: ${room.gameState})`);
                        
                        // If game is active, count as death for payout purposes
                        if (room.gameState === 'ACTIVE') {
                            console.log(`💀 ${player.username} LEFT DURING ACTIVE GAME`);
                            room.deadPlayers.push(player);
                            room.dropFoodOnDeath(player);
                            io.to(socket.roomId).emit('playerDied', socket.id);
                        } else {
                            io.to(socket.roomId).emit('playerLeft', socket.id);
                        }
                        
                        delete room.players[socket.id];
                        socket.leave(socket.roomId);
                    }
                    socket.roomId = null;
                    socket.tier = null;
                    return;
                }
            }
        }
    });

    socket.on('disconnect', () => {
        if (socket.roomId) {
            for (const tier in rooms) {
                if (rooms[tier][socket.roomId]) {
                    rooms[tier][socket.roomId].startDisconnectGracePeriod(socket.id);
                    return;
                }
            }
        }
    });
    
    socket.on('reconnectToGame', async (data) => {
        const { walletAddress } = data;
        
        for (const tierKey in rooms) {
            for (const roomId in rooms[tierKey]) {
                const room = rooms[tierKey][roomId];
                const pendingPlayer = room.pendingReconnects?.[walletAddress];
                
                if (pendingPlayer) {
                    console.log(`🔄 Player reconnecting: ${walletAddress}`);
                    
                    clearTimeout(pendingPlayer.timeout);
                    
                    const snake = pendingPlayer.snake;
                    snake.id = socket.id;
                    room.players[socket.id] = snake;
                    delete room.pendingReconnects[walletAddress];
                    
                    socket.join(room.id);
                    socket.roomId = room.id;
                    socket.tier = tierKey;
                    
                    socket.emit('reconnected', {
                        id: socket.id,
                        x: snake.x,
                        y: snake.y,
                        score: snake.score,
                        food: room.foodItems,
                        tier: room.tier,
                        tierName: room.tierConfig.name
                    });
                    
                    console.log(`✅ Player reconnected: ${snake.username}`);
                    return;
                }
            }
        }
        
        socket.emit('reconnectFailed', 'No active game session found');
    });
});

const PORT = process.env.PORT || 4000;
server.listen(PORT, () => {
    console.log(`\n========================================`);
    console.log(`XERIS SERVER (Tiered Pools) running on port ${PORT}`);
    console.log(`========================================`);
    console.log(`\nTier Configuration:`);
    console.log(`  Junior (1000 XERIS) -> Pool: ${TIERS.junior.poolWalletPublicKey}`);
    console.log(`  Elite  (5000 XERIS) -> Pool: ${TIERS.elite.poolWalletPublicKey}`);
    console.log(`  Master (10000 XERIS) -> Pool: ${TIERS.master.poolWalletPublicKey}`);
    console.log(`\n`);
});