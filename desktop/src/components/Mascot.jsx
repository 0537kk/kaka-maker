import React from 'react';
import {brand, isDefaultBrand} from '../brand.mjs';
import {BrandMark} from './Icons.jsx';

export default function Mascot({ size = 132 }) {
  return (
    <div className="km-mascot" role="img" aria-label={brand.persona} style={{ '--mascot-size': size + 'px' }}>
      <BrandMark size={isDefaultBrand ? '100%' : size * .82} />
    </div>
  );
}
