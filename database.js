const sqlite3 = require('sqlite3').verbose();
const path = require('path');

const dbPath = path.resolve(__dirname, 'game.db');
const db = new sqlite3.Database(dbPath, (err) => {
    if (err) {
        console.error('❌ DB Error:', err.message);
    } else {
        console.log('✅ Connected to SQLite database.');
    }
});

const DB = {
    getPlayer: (walletAddress) => {
        return new Promise((resolve, reject) => {
            db.get("SELECT * FROM players WHERE wallet_address = ?", [walletAddress], (err, row) => {
                if (err) return reject(err);
                if (row) {
                    try {
                        row.inventory = JSON.parse(row.inventory);
                    } catch (e) {
                        row.inventory = ['skin_default', 'trail_default'];
                    }
                    if (!row.active_trail) row.active_trail = 'trail_default';
                    resolve(row);
                } else {
                    const defaultInv = JSON.stringify(["skin_default", "trail_default"]);
                    db.run(
                        "INSERT INTO players (wallet_address, inventory, active_skin, active_trail) VALUES (?, ?, ?, ?)",
                        [walletAddress, defaultInv, "skin_default", "trail_default"],
                        function(err) {
                            if (err) return reject(err);
                            resolve({ 
                                wallet_address: walletAddress, 
                                inventory: ["skin_default", "trail_default"], 
                                active_skin: "skin_default",
                                active_trail: "trail_default"
                            });
                        }
                    );
                }
            });
        });
    },

    addItem: (walletAddress, itemId) => {
        return new Promise((resolve, reject) => {
            db.get("SELECT inventory FROM players WHERE wallet_address = ?", [walletAddress], (err, row) => {
                if (err) return reject(err);
                if (!row) return reject("Player not found");
                
                let inventory = [];
                try {
                    inventory = JSON.parse(row.inventory);
                } catch (e) {
                    inventory = [];
                }

                if (!inventory.includes(itemId)) {
                    inventory.push(itemId);
                    const newInvStr = JSON.stringify(inventory);
                    
                    db.run("UPDATE players SET inventory = ? WHERE wallet_address = ?", [newInvStr, walletAddress], (err) => {
                        if (err) return reject(err);
                        resolve(inventory);
                    });
                } else {
                    resolve(inventory);
                }
            });
        });
    },

    equipSkin: (walletAddress, skinId) => {
        return new Promise((resolve, reject) => {
            db.run("UPDATE players SET active_skin = ? WHERE wallet_address = ?", [skinId, walletAddress], function(err) {
                if (err) {
                    console.error('❌ Skin equip failed:', err);
                    return reject(err);
                }
                console.log('✅ Skin equipped:', skinId, 'for', walletAddress, '(rows:', this.changes + ')');
                resolve(true);
            });
        });
    },

    equipTrail: (walletAddress, trailId) => {
        return new Promise((resolve, reject) => {
            db.run("UPDATE players SET active_trail = ? WHERE wallet_address = ?", [trailId, walletAddress], function(err) {
                if (err) {
                    console.error('❌ Trail equip failed:', err);
                    return reject(err);
                }
                console.log('✅ Trail equipped:', trailId, 'for', walletAddress, '(rows:', this.changes + ')');
                resolve(true);
            });
        });
    }
};

module.exports = DB;