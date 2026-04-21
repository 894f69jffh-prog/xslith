import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import Phaser from 'phaser';
import io from 'socket.io-client'; 

import { Connection, PublicKey, Transaction } from '@solana/web3.js';
import { getAssociatedTokenAddress, createTransferInstruction } from '@solana/spl-token';
import { ConnectionProvider, WalletProvider, useConnection, useWallet } from '@solana/wallet-adapter-react';
import { PhantomWalletAdapter } from '@solana/wallet-adapter-wallets';
import { WalletModalProvider, WalletMultiButton } from '@solana/wallet-adapter-react-ui';

import '@solana/wallet-adapter-react-ui/styles.css';

// --- DEVICE DETECTION ---
// Only use user agent - window width is unreliable (can change with browser resize)
const isMobile = /Mobi|Android|iPhone|iPad|iPod|webOS|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent);

// --- CONFIGURATION ---
const RPC_ENDPOINT = "https://mainnet.helius-rpc.com/?api-key=b96142e2-9a47-4acf-a4d1-be5e2f166aba"; 
const XERIS_MINT = new PublicKey("9ezFthWrDUpSSeMdpLW6SDD9TJigHdc4AuQ5QN5bpump"); 
const HOUSE_WALLET_ADDRESS = new PublicKey("AcBBXVyZHn8pJUph56daHdkuiARAsDdFr5tJ56q5TSSy"); 

const TIERS = {
    junior: { name: 'Junior', entryFee: 1000, color: '#4CAF50', poolWallet: new PublicKey("A7PkyBP5biroz3gk6ZAhtDE5S9P6k3ztXxrYGMKCXZ9N") },
    elite: { name: 'Elite', entryFee: 5000, color: '#2196F3', poolWallet: new PublicKey("Asbvw2K4Wc7Ed4J6KNKdnjkWJbfhqwFbhAJAJ9WUYEvp") },
    master: { name: 'Master', entryFee: 10000, color: '#9C27B0', poolWallet: new PublicKey("FaC59DzZBT1d2vAzbT2GHvz9R7znDo9zvpqZEbSNwU4n") }
};

const Util = { shortenAddress: (addr) => `${addr.slice(0, 4)}...${addr.slice(-4)}` };

// --- CLIENT SNAKE CLASS ---
class ClientSnake {
    constructor(scene, x, y, isMe) {
        this.scene = scene;
        this.isMe = isMe;
        this.score = 0;
        this.sections = [];
        this.targetX = x;
        this.targetY = y;
        this.targetAngle = 0;
        this.serverTrail = []; 
        this.isBoosting = false;

        // BOOST TRAIL - Create particle emitter for boost effect
        try {
            this.boostParticles = scene.add.particles(x, y, 'xerisIcon', {
                speed: { min: 50, max: 150 },
                scale: { start: 0.4, end: 0 },
                lifespan: 400,
                blendMode: 'ADD',
                frequency: 30,
                emitting: false
            });
            this.boostParticles.setDepth(50);
            if (scene.minimap) scene.minimap.ignore(this.boostParticles);
        } catch (e) {
            console.log('Particle system error:', e.message);
            this.boostParticles = null;
        }
        
        this.container = scene.add.container(x, y).setDepth(100); 
        this.headSprite = scene.add.sprite(0, 0, 'skin_default_head').setDisplaySize(40, 40);
        this.nameTag = scene.add.text(0, -45, isMe ? "YOU" : "ENEMY", {
            fontFamily: 'Arial', fontSize: isMobile ? '12px' : '14px', fill: '#ffffff', fontWeight: 'bold', stroke: '#000000', strokeThickness: 3
        }).setOrigin(0.5);
        this.container.add([this.headSprite, this.nameTag]);
        
        // BOOST GLOW - Visual indicator when boosting
        this.boostGlow = scene.add.circle(0, 0, 30, 0xffff00, 0).setDepth(99);
        this.container.add(this.boostGlow);
        
        const dotRadius = isMobile ? 200 : 150;
        this.mapDot = scene.add.circle(x, y, dotRadius, isMe ? 0x00ff00 : 0xff0000).setDepth(2000); 
        scene.cameras.main.ignore(this.mapDot);
        if (scene.minimap) scene.minimap.ignore(this.container);
    }
    
    updateData(data) {
        this.score = data.score; 
        this.targetX = data.x; 
        this.targetY = data.y; 
        this.targetAngle = data.angle;
        this.serverTrail = data.trail || []; 
        this.isBoosting = data.isBoosting || false;
        const trailId = data.trailId || 'trail_default';
        
        // Debug: log trail changes
        if (this.isMe && this.currentTrailId !== trailId) {
            console.log(`🎨 Trail updated: ${this.currentTrailId} -> ${trailId}, boosting: ${this.isBoosting}`);
        }
        
        // TRAIL COLOR CONFIGS
        const trailColors = {
            'trail_default': 0xffaa00,
            'trail_fire': 0xff4400,
            'trail_ice': 0x00ffff,
            'trail_matrix': 0x00ff00,
            'trail_void': 0x9900ff,
            'trail_rainbow': 0xff00ff
        };
        
        const trailColor = trailColors[trailId] || 0xffaa00;

        // Update particle tint if trail changed
        if (this.boostParticles && this.currentTrailId !== trailId) {
            this.boostParticles.setParticleTint(trailColor);
            this.currentTrailId = trailId;
        }
        
        // BOOST VISUAL - Glow around head when boosting
        if (this.isBoosting) {
            this.boostGlow.setFillStyle(trailColor, 0.4);
            this.boostGlow.setScale(1.5);
        } else {
            this.boostGlow.setFillStyle(0xffff00, 0);
        }

        const textureKey = data.color || 'skin_default'; 
        if (this.headSprite.texture.key !== `${textureKey}_head`) this.headSprite.setTexture(`${textureKey}_head`);
        const currentScale = 0.6 + (this.score / 5000); 
        this.container.setScale(currentScale + 0.1);

        while (this.sections.length < this.serverTrail.length) {
            const seg = this.scene.add.sprite(this.container.x, this.container.y, `${textureKey}_body`).setDisplaySize(32, 32).setDepth(1);
            this.sections.push(seg);
            if (this.scene.minimap) this.scene.minimap.ignore(seg);
        }
        while (this.sections.length > this.serverTrail.length) this.sections.pop().destroy();

        this.sections.forEach(seg => {
            seg.setScale(currentScale);
            if (seg.texture.key !== `${textureKey}_body`) seg.setTexture(`${textureKey}_body`);
        });
        
        // Handle boost particles - emit from tail
        if (this.boostParticles) {
            if (this.isBoosting && this.sections.length > 0) {
                const tail = this.sections[this.sections.length - 1];
                this.boostParticles.setPosition(tail.x, tail.y);
                this.boostParticles.start();
            } else {
                this.boostParticles.stop();
            }
        }
    }

    preUpdate() {
        if (!this.container || !this.serverTrail) return;
        this.container.x = Phaser.Math.Linear(this.container.x, this.targetX, 0.25);
        this.container.y = Phaser.Math.Linear(this.container.y, this.targetY, 0.25);
        this.mapDot.setPosition(this.container.x, this.container.y);
        let diff = this.targetAngle - this.headSprite.rotation;
        while (diff < -Math.PI) diff += Math.PI * 2; while (diff > Math.PI) diff -= Math.PI * 2;
        this.headSprite.rotation += diff * 0.25;

        // CAMERA ZOOM - Start zoomed in, zoom out as you grow
        if (this.isMe) {
            const startZoom = isMobile ? 0.6 : 1.2;  // Much more zoomed in to start
            const zoomFactor = 1 + (this.score / 8000);  // Zoom out faster with score
            const minZoom = isMobile ? 0.3 : 0.5;  // Don't zoom out too far
            const targetZoom = Math.max(minZoom, startZoom / zoomFactor);
            this.scene.cameras.main.setZoom(Phaser.Math.Linear(this.scene.cameras.main.zoom, targetZoom, 0.05));
        }

        // DIRECT SYNC - position body segments
        for (let i = 0; i < this.sections.length; i++) {
            const seg = this.sections[i];
            const trailNode = this.serverTrail[i];
            if (trailNode) {
                seg.x = Phaser.Math.Linear(seg.x, trailNode.x, 0.25);
                seg.y = Phaser.Math.Linear(seg.y, trailNode.y, 0.25);
            }
        }
        
        // Update boost particle position to follow tail
        if (this.boostParticles && this.isBoosting && this.sections.length > 0) {
            const tail = this.sections[this.sections.length - 1];
            this.boostParticles.setPosition(tail.x, tail.y);
        }
    }

    destroy() {
        if (this.boostParticles) this.boostParticles.destroy();
        if (this.container) this.container.destroy();
        if (this.mapDot) this.mapDot.destroy(); 
        this.sections.forEach(seg => seg.destroy());
    }
}

// --- UI SCENE ---
class UIScene extends Phaser.Scene {
    constructor() { super({ key: 'UIScene', active: true }); }
    create() {
        const textStyle = { fontFamily: 'Arial', fontSize: isMobile ? '16px' : '24px', fontWeight: 'bold', stroke: '#000', strokeThickness: 4 };
        const spacing = isMobile ? 22 : 35;
        this.scoreText = this.add.text(20, 20, 'SCORE: 0', { ...textStyle, fill: '#00ff00' });
        this.aliveText = this.add.text(20, 20 + spacing, 'ALIVE: 0', { ...textStyle, fill: '#ff4444' });
        this.tierText = this.add.text(20, 20 + (spacing * 2), '', { ...textStyle, fill: '#ffd700' });
        this.readyText = this.add.text(20, 20 + (spacing * 3), '', { ...textStyle, fill: '#00ffff', fontSize: isMobile ? '14px' : '20px' });
        
        this.leaderboardText = this.add.text(this.scale.width - 20, isMobile ? 20 : 70, '', { 
            fontFamily: 'monospace', fontSize: isMobile ? '10px' : '16px', fill: '#fff', align: 'right', stroke: '#000', strokeThickness: 4 
        }).setOrigin(1, 0);

        this.statusText = this.add.text(this.scale.width / 2, 100, '', { ...textStyle, fontSize: isMobile ? '20px' : '32px', fill: '#fff' }).setOrigin(0.5);

        // Ready button for mobile (centered bottom)
        if (isMobile) {
            this.readyButton = this.add.text(this.scale.width / 2, this.scale.height - 150, '🎮 TAP TO READY', {
                fontFamily: 'Arial', fontSize: '24px', fontWeight: 'bold', fill: '#00ff00',
                backgroundColor: '#000000aa', padding: { x: 20, y: 15 }
            }).setOrigin(0.5).setInteractive().setVisible(false);
            
            this.readyButton.on('pointerdown', () => {
                const gameScene = this.scene.get('GameScene');
                if (gameScene && gameScene.socket && !gameScene.isReady) {
                    gameScene.socket.emit('playerReady');
                    gameScene.isReady = true;
                    this.readyButton.setText('✅ READY!');
                    this.readyButton.setStyle({ fill: '#888888' });
                    this.readyButton.disableInteractive();
                }
            });
        }

        // Ready hint for desktop
        this.readyHint = this.add.text(this.scale.width / 2, this.scale.height - 100, 'Press F to Ready Up!', {
            fontFamily: 'Arial', fontSize: isMobile ? '16px' : '24px', fontWeight: 'bold', fill: '#00ffff',
            stroke: '#000', strokeThickness: 4
        }).setOrigin(0.5).setVisible(false);

        const mapSize = isMobile ? 100 : 200;
        const margin = 20;
        const x = this.scale.width - mapSize - margin;
        const y = this.scale.height - mapSize - margin;
        const graphics = this.add.graphics();
        graphics.lineStyle(4, 0x00ff00, 0.8); graphics.strokeRect(x, y, mapSize, mapSize);
        this.add.text(x + 5, y + 5, 'RADAR', { fontFamily: 'Arial', fontSize: '10px', fill: '#00ff00' });
        
        this.scale.on('resize', this.handleResize, this);
    }

    handleResize(gameSize) {
        const width = gameSize.width;
        const height = gameSize.height;
        
        // Reposition right-aligned elements
        this.leaderboardText?.setPosition(width - 20, isMobile ? 20 : 70);
        this.statusText?.setPosition(width / 2, 100);
        this.readyHint?.setPosition(width / 2, height - 100);
        if (isMobile && this.readyButton) {
            this.readyButton.setPosition(width / 2, height - 150);
        }
    }
    
    showReadyUI(show) {
        if (isMobile && this.readyButton) {
            this.readyButton.setVisible(show);
        }
        if (this.readyHint) {
            this.readyHint.setVisible(show && !isMobile);
        }
    }
    
    updateReadyStatus(readyCount, totalPlayers, isReady) {
        if (this.readyText) {
            if (totalPlayers >= 2) {
                this.readyText.setText(`READY: ${readyCount}/${totalPlayers}`);
            } else {
                this.readyText.setText('');
            }
        }
        
        // Update button text if already ready
        if (isMobile && this.readyButton && isReady) {
            this.readyButton.setText('✅ READY!');
            this.readyButton.setStyle({ fill: '#888888' });
        }
    }
}

// --- GAME SCENE ---
class GameScene extends Phaser.Scene {
    constructor() { super({ key: 'GameScene' }); }
    preload() {
        const v = '3'; // Cache buster - increment when assets change
        this.load.image('xerisIcon', `/assets/xeris-coin.png?v=${v}`); 
        this.load.image('background', `/assets/tile.png?v=${v}`); 
        ['skin_default', 'skin_bio_synth', 'skin_copper', 'skin_hydro', 'skin_terra', 'skin_skull', 'skin_solar', 'skin_rose', 'skin_chrome', 'skin_chainwhip', 'skin_xeris', 'skin_carbon', 'skin_ghost', 'skin_nebula', 'skin_gold', 'skin_biomass', 'skin_waka', 'skin_diamondvoid', 'skin_destroyer'].forEach(tex => {
            this.load.image(`${tex}_head`, `/assets/skins/${tex}_head.png?v=${v}`);
            this.load.image(`${tex}_body`, `/assets/skins/${tex}_body.png?v=${v}`);
        });
    }

    create() {
        const worldBorder = this.add.rectangle(0, 0, 10000, 10000);
        worldBorder.setStrokeStyle(20, 0xff0000);
        const tileSprite = this.add.tileSprite(0, 0, 10000, 10000, 'background').setDepth(-10);
        const mapSize = isMobile ? 100 : 200;
        const margin = 20;
        const x = this.scale.width - mapSize - margin;
        const y = this.scale.height - mapSize - margin;
        this.minimap = this.cameras.add(x, y, mapSize, mapSize).setZoom(mapSize / 10000).setName('minimap').setBackgroundColor(0x001100); 
        this.minimap.centerOn(0, 0);
        this.minimap.ignore([worldBorder, tileSprite]);

        this.snakeMap = {}; this.foodMap = {}; 
        this.isReady = false; // Track if player has clicked ready
        this.currentGameState = 'WAITING';
        
        // F key for ready (desktop)
        if (!isMobile) {
            this.input.keyboard.on('keydown-F', () => {
                if (this.socket && !this.isReady && this.currentGameState === 'WAITING') {
                    this.socket.emit('playerReady');
                    this.isReady = true;
                    console.log('🎮 Sent ready signal');
                }
            });
        }
        
        this.setupSocket();
        this.events.on('registry_change', () => this.setupSocket());
    }

    setupSocket() {
        this.socket = this.registry.get('socket'); 
        if (!this.socket) return;

        // Remove any existing listeners to prevent duplicates
        this.socket.off('joined');
        this.socket.off('gameState');
        this.socket.off('playerDied');
        this.socket.off('playerLeft');
        this.socket.off('roundReset');
        this.socket.off('readyUpdate');
        this.socket.off('allPlayersReady');

        this.socket.on('joined', (data) => {
            console.log('🎮 Joined game, clearing old state...');
            // Clear any existing snakes/food from previous game
            for (const id in this.snakeMap) {
                this.snakeMap[id].destroy();
            }
            for (const id in this.foodMap) {
                this.foodMap[id].destroy();
            }
            this.snakeMap = {};
            this.foodMap = {};
            this.myScore = 0;
            this.isReady = false; // Reset ready status on new join
            
            // Reset camera
            this.cameras.main.stopFollow();
            this.cameras.main.setZoom(isMobile ? 0.6 : 1.2);
            
            Object.values(data.food || {}).forEach(f => {
                if (!this.foodMap[f.id]) {
                    const foodSprite = this.add.sprite(f.x, f.y, 'xerisIcon').setScale(0.5);
                    this.foodMap[f.id] = foodSprite;
                    if (this.minimap) this.minimap.ignore(foodSprite);
                }
            });
            console.log('🎮 Game state cleared, ready for new game');
        });
        
        this.socket.on('gameState', (data) => this.handleServerUpdate(data));
        
        this.socket.on('playerDied', (id) => {
            console.log(`💀 Player died: ${id}, my id: ${this.socket?.id}`);
            if (this.socket && id === this.socket.id) {
                this.registry.get('onGameOver')(this.myScore);
            }
            if (this.snakeMap[id]) { 
                this.snakeMap[id].destroy(); 
                delete this.snakeMap[id]; 
            }
        });
        
        this.socket.on('playerLeft', (id) => {
            if (this.snakeMap[id]) { 
                console.log(`👋 Player left: ${id}`);
                this.snakeMap[id].destroy(); 
                delete this.snakeMap[id]; 
            }
        });
        
        this.socket.on('roundReset', (msg) => {
            console.log('🔄 Round reset:', msg);
            // Clean up ALL snakes on round reset
            for (const id in this.snakeMap) {
                this.snakeMap[id].destroy();
            }
            this.snakeMap = {};
            this.myScore = 0;
            this.isReady = false; // Reset ready status for new round
            
            // Check if we won or lost
            const myUsername = this.registry.get('username');
            if (msg && msg.includes(myUsername)) {
                this.registry.get('onVictory')(msg);
            } else if (msg && msg.includes('WINNER')) {
                // Someone else won, we lost
                this.registry.get('onGameOver')(this.myScore);
            }
        });
        
        this.socket.on('readyUpdate', (data) => {
            console.log(`🎮 Ready update: ${data.readyCount}/${data.totalPlayers}`);
            const ui = this.scene.get('UIScene');
            if (ui) {
                ui.updateReadyStatus(data.readyCount, data.totalPlayers, this.isReady);
            }
        });
        
        this.socket.on('allPlayersReady', () => {
            console.log('🎮 All players ready! Starting soon...');
            const ui = this.scene.get('UIScene');
            if (ui && ui.statusText) {
                ui.statusText.setText('ALL READY! Starting in 10s...');
            }
        });
        
        // Join the game
        console.log('🎮 Emitting joinGame...');
        this.socket.emit('joinGame', { 
            username: this.registry.get('username'), 
            walletAddress: this.registry.get('walletAddress'), 
            tier: this.registry.get('selectedTier') 
        });
    }

    handleServerUpdate(data) {
        if (!data) return;
        this.currentGameState = data.state;
        const ui = this.scene.get('UIScene');
        if (ui) {
            ui.scoreText?.setText(`SCORE: ${Math.floor(this.myScore || 0)}`);
            ui.aliveText?.setText(`ALIVE: ${data.players.length}`);
            ui.tierText?.setText(`🏆 ${data.tierName || 'Junior'} Arena`);
            let lb = "🏆 LEADERBOARD 🏆\n";
            data.leaderboard?.forEach((p, i) => lb += `#${i+1} ${p.username}: ${p.score}\n`);
            ui.leaderboardText?.setText(lb);
            
            if (data.state === 'WAITING') {
                const count = data.players.length;
                const readyCount = data.readyCount || 0;
                
                if (count < 2) {
                    ui.statusText?.setText(`WAITING FOR PLAYERS (${count}/100)`);
                    ui.showReadyUI(false);
                } else {
                    ui.statusText?.setText(`MATCH STARTING: ${data.lobbyTime}s`);
                    // Show ready button if not already ready
                    ui.showReadyUI(!this.isReady);
                }
                
                // Update ready count display
                ui.updateReadyStatus(readyCount, count, this.isReady);
            } else { 
                ui.statusText?.setText(''); 
                ui.showReadyUI(false);
                ui.updateReadyStatus(0, 0, false);
            }
        }
        if (data.foodEvents) {
            data.foodEvents.add.forEach(f => { 
                if (!this.foodMap[f.id]) {
                    const foodSprite = this.add.sprite(f.x, f.y, 'xerisIcon').setScale(0.5);
                    this.foodMap[f.id] = foodSprite;
                    if (this.minimap) this.minimap.ignore(foodSprite);
                }
            });
            data.foodEvents.remove.forEach(id => { if (this.foodMap[id]) { this.foodMap[id].destroy(); delete this.foodMap[id]; } });
        }
        
        // Build set of current player IDs from server
        const currentPlayerIds = new Set(data.players.map(p => p.id));
        
        // Remove any snakes that are no longer in the server's player list (ghost cleanup)
        for (const id in this.snakeMap) {
            if (!currentPlayerIds.has(id)) {
                console.log(`🧹 Cleaning up ghost snake: ${id}`);
                this.snakeMap[id].destroy();
                delete this.snakeMap[id];
            }
        }
        
        // Update/create snakes from server data
        data.players.forEach(p => {
            if (!this.snakeMap[p.id]) {
                const isMe = this.socket && p.id === this.socket.id;
                console.log(`🐍 Creating snake for ${p.username}, isMe: ${isMe}, id: ${p.id}`);
                this.snakeMap[p.id] = new ClientSnake(this, p.x, p.y, isMe);
                if (isMe) {
                    console.log(`📷 Starting camera follow for my snake`);
                    this.cameras.main.startFollow(this.snakeMap[p.id].container, true, 0.05, 0.05);
                }
            }
            this.snakeMap[p.id].updateData(p);
            if (this.socket && p.id === this.socket.id) this.myScore = p.score;
        });
    }

    update() {
        if (!this.socket || !this.socket.id || !this.snakeMap[this.socket.id]) return;
        for (const id in this.snakeMap) this.snakeMap[id].preUpdate();
        const mySnake = this.snakeMap[this.socket.id];
        
        if (isMobile) {
            const boostZone = 100;
            let isBoosting = false;
            let steerAngle = mySnake.headSprite.rotation;
            let hasSteerTouch = false;
            
            for (let i = 0; i < this.input.manager.pointersTotal; i++) {
                const pointer = this.input.manager.pointers[i];
                if (!pointer || !pointer.isDown) continue;
                const inBoostZone = pointer.x < boostZone && pointer.y > (this.scale.height - boostZone);
                if (inBoostZone) isBoosting = true;
                else {
                    const worldPoint = this.cameras.main.getWorldPoint(pointer.x, pointer.y);
                    steerAngle = Phaser.Math.Angle.Between(mySnake.container.x, mySnake.container.y, worldPoint.x, worldPoint.y);
                    hasSteerTouch = true;
                }
            }
            if (hasSteerTouch) mySnake.headSprite.rotation = steerAngle;
            this.socket.emit('playerInput', { angle: mySnake.headSprite.rotation, isBoosting: isBoosting });
        } else {
            const pointer = this.input.activePointer;
            const worldPoint = this.cameras.main.getWorldPoint(pointer.x, pointer.y);
            const angle = Phaser.Math.Angle.Between(mySnake.container.x, mySnake.container.y, worldPoint.x, worldPoint.y);
            mySnake.headSprite.rotation = angle;
            this.socket.emit('playerInput', { angle: angle, isBoosting: pointer.isDown });
        }
    }
}

// --- LOBBY COMPONENT ---
const Lobby = () => {
    const { publicKey, sendTransaction, connected } = useWallet();
    const { connection } = useConnection();
    const [gameState, setGameState] = useState('MENU'); 
    const [status, setStatus] = useState(''); 
    const [winner, setWinner] = useState('');
    const [selectedTier, setSelectedTier] = useState(null);
    const [showShop, setShowShop] = useState(false);
    const [shopSection, setShopSection] = useState('MENU');
    const [trailCatalog, setTrailCatalog] = useState({});
    const [activeTrail, setActiveTrail] = useState('trail_default');
    const [catalog, setCatalog] = useState({});
    const [inventory, setInventory] = useState([]);
    const [activeSkin, setActiveSkin] = useState('skin_default'); 
    const [showRules, setShowRules] = useState(false);
    const socketRef = useRef(null);

    useEffect(() => {
        socketRef.current = io('https://xeris.win', { transports: ['websocket'] });
        const s = socketRef.current;
        
        // --- FIXED INVENTORY LISTENER ---
        s.on('inventoryData', (data) => {
            console.log("🛒 Shop Data Received:", data); 
            setCatalog(data.catalog || {});
            setTrailCatalog(data.trailCatalog || {});
            setInventory(data.owned || []);
            setActiveSkin(data.active || data.activeSkin || 'skin_default');
            setActiveTrail(data.activeTrail || 'trail_default');
        });
        
        s.on('updateInventory', (data) => {
            if (data.active) setActiveSkin(data.active);
            if (data.activeTrail) setActiveTrail(data.activeTrail);
        });
        
        s.on('purchaseSuccess', (data) => {
            setInventory(data.owned || []);
            if (data.active) setActiveSkin(data.active);
            if (data.activeTrail) setActiveTrail(data.activeTrail);
            setStatus('Purchase successful!');
            setTimeout(() => setStatus(''), 2000);
        });

        s.on('purchaseFailed', (msg) => {
            setStatus(`Purchase failed: ${msg}`);
            setTimeout(() => setStatus(''), 3000);
        });
        
        return () => { if (socketRef.current) socketRef.current.disconnect(); };
    }, []);

    useEffect(() => {
        if (publicKey && socketRef.current) socketRef.current.emit('requestStore', publicKey.toString());
    }, [publicKey, showShop]);

    const handleBuyItem = async (itemId, price) => {
        if (!publicKey) return;
        setStatus(`Buying ${itemId}...`);
        try {
            const dec = 10 ** 6;
            const pTA = await getAssociatedTokenAddress(XERIS_MINT, publicKey);
            const hTA = await getAssociatedTokenAddress(XERIS_MINT, HOUSE_WALLET_ADDRESS);
            const tx = new Transaction().add(createTransferInstruction(pTA, hTA, publicKey, BigInt(price * dec)));
            const sig = await sendTransaction(tx, connection);
            await connection.confirmTransaction(sig, 'confirmed');
            socketRef.current.emit('verifyPurchase', { walletAddress: publicKey.toString(), signature: sig, itemId: itemId });
            setStatus('');
        } catch (e) { alert("Check balance"); setStatus(''); }
    };

    const handleEquipItem = (itemId, type) => {
        const event = type === 'trail' ? 'equipTrail' : 'equipItem';
        socketRef.current.emit(event, { walletAddress: publicKey.toString(), itemId: itemId });
        
        // Update UI immediately (optimistic update)
        if (type === 'trail') {
            setActiveTrail(itemId);
        } else {
            setActiveSkin(itemId);
        }
    };

    const handleTierEntry = async (tier) => {
        if (!publicKey) return;
        const cfg = TIERS[tier];
        setStatus(`Entering ${cfg.name}...`);
        try {
            const dec = 10 ** 6;
            const pTA = await getAssociatedTokenAddress(XERIS_MINT, publicKey);
            const hTA = await getAssociatedTokenAddress(XERIS_MINT, HOUSE_WALLET_ADDRESS);
            const poolTA = await getAssociatedTokenAddress(XERIS_MINT, cfg.poolWallet);
            const tx = new Transaction();
            tx.add(createTransferInstruction(pTA, hTA, publicKey, BigInt(Math.floor(cfg.entryFee * 0.09 * dec))));
            tx.add(createTransferInstruction(pTA, poolTA, publicKey, BigInt(Math.floor(cfg.entryFee * 0.91 * dec))));
            const sig = await sendTransaction(tx, connection);
            await connection.confirmTransaction(sig, 'confirmed');
            setSelectedTier(tier); setGameState('PLAYING');
        } catch (e) { alert("Check balance"); setStatus(''); }
    };

    const handleReturnToMenu = () => {
        // Tell server we're leaving the game
        if (socketRef.current) {
            socketRef.current.emit('leaveGame');
        }
        setGameState('MENU');
        setSelectedTier(null);
        setStatus(''); // Clear status text
        setWinner('');
    };

    if (gameState === 'VICTORY') return <div style={styles.fullscreen}><div style={styles.overlay}></div><div style={styles.content}><h1 style={{color:'gold', fontSize:'60px'}}>VICTORY</h1><p>{winner}</p><button onClick={handleReturnToMenu} style={styles.btnGreen}>RETURN</button></div></div>;
    if (gameState === 'GAMEOVER') return <div style={styles.fullscreen}><div style={styles.overlay}></div><div style={styles.content}><h1 style={{color:'red', fontSize:'60px'}}>GAME OVER</h1><button onClick={handleReturnToMenu} style={styles.btnGreen}>RETURN</button></div></div>;

    if (gameState === 'PLAYING') {
        return (
            <div style={{ position: 'relative', width: '100%', height: '100%' }}>
                <PhaserGameComponent username={Util.shortenAddress(publicKey.toString())} walletAddress={publicKey.toString()} selectedTier={selectedTier} onGameOver={() => setGameState('GAMEOVER')} onVictory={(msg) => { setWinner(msg); setGameState('VICTORY'); }} socket={socketRef.current} />
                {isMobile && <div style={styles.mobileBoostIndicator}>BOOST ZONE</div>}
            </div>
        );
    }

    return (
        <div style={styles.fullscreen}>
            <div style={styles.overlay}></div>
            <div style={styles.content}>
                <h1 style={styles.title}>XERIS BATTLE ROYALE</h1>
                <WalletMultiButton style={{ margin: '0 auto 20px auto' }} />
                {connected && !showShop && !showRules && (
                    <>
                        <div style={styles.tierContainer}>
                            {/* BETA: Only Junior tier enabled */}
                            <button onClick={() => handleTierEntry('junior')} style={{ ...styles.tierButton, background: TIERS.junior.color }}>
                                <b>{TIERS.junior.name}</b><br/>{TIERS.junior.entryFee} XERIS
                            </button>
                            {/* Locked tiers - shown but disabled */}
                            <button disabled style={{ ...styles.tierButton, background: '#444', opacity: 0.5, cursor: 'not-allowed' }}>
                                <b>Elite</b><br/>🔒 COMING SOON
                            </button>
                            <button disabled style={{ ...styles.tierButton, background: '#444', opacity: 0.5, cursor: 'not-allowed' }}>
                                <b>Master</b><br/>🔒 COMING SOON
                            </button>
                        </div>
                        <div style={{ display: 'flex', gap: '10px', justifyContent: 'center', flexWrap: 'wrap' }}>
                            <button onClick={() => setShowShop(true)} style={styles.btnBlue}>XERIS STORE</button>
                            <button onClick={() => setShowRules(true)} style={{...styles.btnBlue, background: '#ff9800'}}>HOW TO PLAY</button>
                        </div>
                    </>
                )}
                {showRules && (
                    <div style={styles.rulesContainer}>
                        <button onClick={() => setShowRules(false)} style={styles.closeButton}>✕</button>
                        <h2 style={{color: '#00ff00', marginBottom: '15px', textShadow: '0 0 10px #00ff00'}}>HOW TO PLAY</h2>
                        
                        <div style={styles.rulesSection}>
                            <h3 style={{color: '#00ffff', margin: '10px 0 5px 0'}}>🎮 CONTROLS</h3>
                            <div style={styles.rulesText}>
                                <p><b>Desktop:</b> Mouse to steer, Hold Left Click to boost</p>
                                <p><b>Mobile:</b> Touch to steer, Bottom-left corner to boost</p>
                                <p><b>Ready Up:</b> Press F (desktop) or tap READY button (mobile)</p>
                            </div>
                        </div>
                        
                        <div style={styles.rulesSection}>
                            <h3 style={{color: '#ff4444', margin: '10px 0 5px 0'}}>⚔️ GAMEPLAY</h3>
                            <div style={styles.rulesText}>
                                <p>• Collect XERIS coins to grow your snake</p>
                                <p>• Avoid hitting other snakes' bodies</p>
                                <p>• Boosting costs score but makes you faster</p>
                                <p>• Hitting walls = instant death</p>
                                <p>• Last snake standing wins!</p>
                            </div>
                        </div>
                        
                        <div style={styles.rulesSection}>
                            <h3 style={{color: '#ffd700', margin: '10px 0 5px 0'}}>💰 PAYOUTS</h3>
                            <div style={styles.rulesText}>
                                <p>• Entry fee goes to prize pool (91%) + house (9%)</p>
                                <p>• Top 20 players split the prize pool</p>
                                <p>• Higher placement = bigger reward</p>
                                <p>• Payouts sent automatically via Solana</p>
                            </div>
                        </div>
                        
                        <div style={styles.rulesSection}>
                            <h3 style={{color: '#00ff00', margin: '10px 0 5px 0'}}>⏱️ READY SYSTEM</h3>
                            <div style={styles.rulesText}>
                                <p>• When 2+ players are in lobby, you can "Ready Up"</p>
                                <p>• If ALL players ready, countdown skips to 10 seconds</p>
                                <p>• No more waiting for the full timer!</p>
                            </div>
                        </div>
                    </div>
                )}
                {showShop && (
                    <div style={styles.shopContainer}>
                        {/* Close button - fixed position for mobile */}
                        <button onClick={() => { setShowShop(false); setShopSection('MENU'); }} style={styles.closeButton}>✕</button>
                        
                        <h2 style={{color: '#fff', marginBottom: isMobile ? '10px' : '20px', textShadow: '0 0 10px #00ff00', fontSize: isMobile ? '18px' : '24px'}}>XERIS MARKETPLACE</h2>
                        
                        {shopSection === 'MENU' && (
                            <div style={styles.categoryContainer}>
                                <div onClick={() => setShopSection('SKINS')} style={styles.categoryBox}>
                                    <h3 style={{fontSize: isMobile ? '18px' : '24px', color: '#00ff00', margin: 0}}>SKINS</h3>
                                    <p style={{color: '#ccc', fontSize: isMobile ? '12px' : '14px', margin: '5px 0 0 0'}}>Customize your appearance</p>
                                </div>
                                <div onClick={() => setShopSection('TRAILS')} style={styles.categoryBox}>
                                    <h3 style={{fontSize: isMobile ? '18px' : '24px', color: '#00ffff', margin: 0}}>TRAILS</h3>
                                    <p style={{color: '#ccc', fontSize: isMobile ? '12px' : '14px', margin: '5px 0 0 0'}}>Customize your boost effect</p>
                                </div>
                            </div>
                        )}

                        {shopSection === 'SKINS' && (
                            <>
                                <div style={styles.shopGrid}>
                                    {Object.keys(catalog).length === 0 ? (
                                        <p style={{color: '#fff'}}>Loading skins...</p>
                                    ) : Object.keys(catalog).map(id => {
                                        const skin = catalog[id];
                                        return (
                                            <div key={id} style={styles.shopItem}>
                                                <img src={`/assets/skins/${skin.texture}_head.png`} style={styles.skinPreview} alt=""/>
                                                <p style={{color:'#fff', fontSize: isMobile ? '12px' : '14px', margin: '5px 0'}}>{skin.name}</p>
                                                {inventory.includes(id) ? 
                                                    <button onClick={()=>handleEquipItem(id, 'skin')} style={activeSkin === id ? styles.btnEquipped : styles.btnEquip}>{activeSkin === id ? 'ACTIVE' : 'EQUIP'}</button> : 
                                                    <button onClick={()=>handleBuyItem(id, skin.price)} style={styles.btnBuy}>{skin.price}</button>
                                                }
                                            </div>
                                        );
                                    })}
                                </div>
                                <button onClick={() => setShopSection('MENU')} style={{...styles.btnBlue, marginTop:'15px'}}>BACK</button>
                            </>
                        )}

                        {shopSection === 'TRAILS' && (
                            <>
                                <div style={styles.shopGrid}>
                                    {Object.keys(trailCatalog).length === 0 ? (
                                        <p style={{color: '#fff'}}>Loading trails...</p>
                                    ) : Object.keys(trailCatalog).map(id => {
                                        const trail = trailCatalog[id];
                                        const colorHex = trail.color ? trail.color.toString(16).padStart(6, '0') : 'ffffff';
                                        return (
                                            <div key={id} style={styles.shopItem}>
                                                <div style={{width: isMobile ? 35 : 50, height: isMobile ? 35 : 50, borderRadius: '50%', background: `#${colorHex}`, margin: '0 auto 8px auto', boxShadow: `0 0 15px #${colorHex}`}}></div>
                                                <p style={{color:'#fff', fontSize: isMobile ? '12px' : '14px', margin: '5px 0'}}>{trail.name}</p>
                                                {inventory.includes(id) ? 
                                                    <button onClick={()=>handleEquipItem(id, 'trail')} style={activeTrail === id ? styles.btnEquipped : styles.btnEquip}>{activeTrail === id ? 'ACTIVE' : 'EQUIP'}</button> : 
                                                    <button onClick={()=>handleBuyItem(id, trail.price)} style={styles.btnBuy}>{trail.price}</button>
                                                }
                                            </div>
                                        );
                                    })}
                                </div>
                                <button onClick={() => setShopSection('MENU')} style={{...styles.btnBlue, marginTop:'15px'}}>BACK</button>
                            </>
                        )}
                    </div>
                )}
                <p style={{ color: '#ffd700', marginTop: '10px' }}>{status}</p>
            </div>
        </div>
    );
};

const styles = {
    fullscreen: { position: 'relative', height: '100vh', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', backgroundImage: 'url(/assets/lobby-bg.jpg)', backgroundSize: 'cover', backgroundPosition: 'center', color: '#fff', textAlign: 'center', overflow: 'hidden' },
    overlay: { position: 'absolute', top: 0, left: 0, width: '100%', height: '100%', background: 'rgba(0,0,0,0.7)', zIndex: 1 },
    content: { position: 'relative', zIndex: 10, width: '100%', maxWidth: '600px', padding: '0 10px', boxSizing: 'border-box' },
    title: { fontSize: isMobile ? '28px' : '64px', color: '#00ff00', textShadow: '0 0 20px #004400', marginBottom: '20px' },
    tierContainer: { display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: '10px', marginBottom: '20px' },
    tierButton: { padding: isMobile ? '12px 15px' : '20px', borderRadius: '12px', border: '1px solid rgba(255,255,255,0.3)', color: '#fff', cursor: 'pointer', minWidth: isMobile ? '100px' : '140px', fontSize: isMobile ? '12px' : '16px' },
    btnBlue: { padding: isMobile ? '10px 16px' : '12px 24px', background: '#0066cc', color: '#fff', border: 'none', borderRadius: '8px', cursor: 'pointer', fontWeight: 'bold', fontSize: isMobile ? '12px' : '14px' },
    btnGreen: { padding: isMobile ? '10px 16px' : '12px 24px', background: '#00aa00', color: '#fff', border: 'none', borderRadius: '8px', cursor: 'pointer', fontWeight: 'bold', fontSize: isMobile ? '12px' : '14px' },
    shopContainer: { 
        position: 'relative',
        background: 'rgba(20, 20, 20, 0.98)', 
        padding: isMobile ? '15px 10px 15px 10px' : '30px', 
        paddingTop: isMobile ? '45px' : '30px',
        borderRadius: '15px', 
        border: '1px solid #00ff00', 
        maxHeight: isMobile ? '85vh' : '80vh', 
        maxWidth: isMobile ? '95vw' : '600px',
        width: '100%',
        overflowY: 'auto',
        boxSizing: 'border-box'
    },
    shopGrid: { 
        display: 'grid', 
        gridTemplateColumns: isMobile ? 'repeat(2, 1fr)' : 'repeat(3, 1fr)', 
        gap: isMobile ? '8px' : '15px',
        maxHeight: isMobile ? '55vh' : '50vh',
        overflowY: 'auto',
        padding: '5px'
    },
    shopItem: { 
        background: '#333', 
        padding: isMobile ? '10px 5px' : '15px', 
        borderRadius: '10px', 
        textAlign: 'center' 
    },
    skinPreview: { width: isMobile ? '35px' : '50px', marginBottom: '5px' },
    btnBuy: { background: '#ffaa00', border: 'none', padding: isMobile ? '4px 8px' : '5px 10px', borderRadius: '5px', cursor: 'pointer', fontSize: isMobile ? '11px' : '14px' },
    btnEquip: { background: '#555', color: '#fff', border: 'none', padding: isMobile ? '4px 8px' : '5px 10px', borderRadius: '5px', cursor: 'pointer', fontSize: isMobile ? '11px' : '14px' },
    btnEquipped: { background: '#00aa00', color: '#fff', border: 'none', padding: isMobile ? '4px 8px' : '5px 10px', borderRadius: '5px', fontSize: isMobile ? '11px' : '14px' },
    mobileBoostIndicator: { position: 'absolute', bottom: '20px', left: '20px', width: '80px', height: '80px', borderRadius: '50%', border: '2px dashed rgba(0,255,0,0.4)', backgroundColor: 'rgba(0,255,0,0.05)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'rgba(0,255,0,0.4)', fontSize: '10px', pointerEvents: 'none', zIndex: 100 },
    categoryContainer: {
        display: 'flex', 
        flexDirection: isMobile ? 'column' : 'row',
        gap: isMobile ? '15px' : '20px', 
        justifyContent: 'center', 
        alignItems: 'center',
        padding: isMobile ? '20px 0' : '40px 0'
    },
    categoryBox: {
        width: isMobile ? '80%' : '180px', 
        height: isMobile ? '80px' : '150px', 
        background: 'rgba(0,0,0,0.8)', 
        border: '2px solid #555', 
        borderRadius: '15px', 
        display: 'flex', 
        flexDirection: 'column', 
        alignItems: 'center', 
        justifyContent: 'center', 
        cursor: 'pointer'
    },
    closeButton: {
        position: 'absolute',
        top: isMobile ? '8px' : '10px',
        right: isMobile ? '8px' : '10px',
        background: '#ff3333',
        border: 'none',
        color: 'white',
        width: isMobile ? '32px' : '30px',
        height: isMobile ? '32px' : '30px',
        borderRadius: '50%',
        cursor: 'pointer',
        fontSize: isMobile ? '18px' : '16px',
        fontWeight: 'bold',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 100
    },
    rulesContainer: { 
        position: 'relative',
        background: 'rgba(20, 20, 20, 0.98)', 
        padding: isMobile ? '15px 15px 15px 15px' : '30px', 
        paddingTop: isMobile ? '45px' : '30px',
        borderRadius: '15px', 
        border: '1px solid #ff9800', 
        maxHeight: isMobile ? '85vh' : '80vh', 
        maxWidth: isMobile ? '95vw' : '500px',
        width: '100%',
        overflowY: 'auto',
        boxSizing: 'border-box',
        textAlign: 'left'
    },
    rulesSection: {
        marginBottom: isMobile ? '12px' : '15px',
        padding: isMobile ? '8px' : '10px',
        background: 'rgba(255,255,255,0.05)',
        borderRadius: '8px'
    },
    rulesText: {
        color: '#ccc',
        fontSize: isMobile ? '12px' : '14px',
        lineHeight: '1.5'
    }
};

const PhaserGameComponent = ({ username, walletAddress, selectedTier, onGameOver, onVictory, socket }) => {
    const gameRef = useRef(null);
    useEffect(() => {
        const config = { 
            type: Phaser.AUTO, 
            width: window.innerWidth, 
            height: window.innerHeight, 
            parent: 'phaser-game', 
            scene: [GameScene, UIScene],
            input: {
                activePointers: 3, 
            },
            scale: {
                mode: Phaser.Scale.RESIZE,
                autoCenter: Phaser.Scale.CENTER_BOTH
            }
        };
        gameRef.current = new Phaser.Game(config);
        gameRef.current.registry.set({ socket, username, walletAddress, selectedTier, onGameOver, onVictory });
        
        // Handle window resize
        const handleResize = () => {
            if (gameRef.current) {
                gameRef.current.scale.resize(window.innerWidth, window.innerHeight);
            }
        };
        window.addEventListener('resize', handleResize);
        
        return () => {
            window.removeEventListener('resize', handleResize);
            gameRef.current.destroy(true);
        };
    }, []);
    return <div id="phaser-game" style={{ width: '100%', height: '100%' }} />;
};

const GameWindow = () => {
    const wallets = useMemo(() => [new PhantomWalletAdapter()], []);
    return (
        <ConnectionProvider endpoint={RPC_ENDPOINT}>
            <WalletProvider wallets={wallets} autoConnect>
                <WalletModalProvider><Lobby /></WalletModalProvider>
            </WalletProvider>
        </ConnectionProvider>
    );
};
export default GameWindow;