import React from 'react';
import ReactDOM from 'react-dom/client';
import './index.css';
import GameWindow from './GameWindow'; 

// This connects your React code to the "root" div in your HTML
const root = ReactDOM.createRoot(document.getElementById('root'));
root.render(
  <React.StrictMode>
    <GameWindow />
  </React.StrictMode>
);